"""A heavy plan sheet (T230; IAH Terminal B's Level 01 composite, 2026-12-02): the job reads the
sheet with no lock and no transaction, each heavy stage in a process of its own; a composite is
counted and drawn one placed sheet at a time; its characters become words sheet by sheet; no
route runs a database call on the event loop; and the grid of a building that prefixes its
lines (`P1` … `P29`, `PA` … `PK`, primes for the mirrored half) is read as one set, while the
letters of symbols and a sheet border's own zone marks are not taken for one."""

import inspect
import io
import os
import uuid

import pdfplumber
import pypdfium2 as pdfium
import pytest
from conftest import SERVER_DIR
from fastapi.routing import APIRoute
from PIL import ImageChops
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from test_plans import _project_with_level, _run, _small_pdf

from app.jobs import plan_analysis as pa
from app.jobs import plan_raster, plan_stage, plans, runner
from app.main import app
from app.models import ImportBatch, Level, Project, User

IAH_L1 = SERVER_DIR.parent / "fixtures" / "IAH_L1_Ticketing_Composite_vector.pdf"

# ------------------------------------------------------------ a composite


def _write(objs: list[bytes]) -> bytes:
    out = bytearray(b"%PDF-1.7\n")
    offsets = []
    for n, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % n + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


def _stream(body: bytes, head: bytes = b"") -> bytes:
    return b"<< %s /Length %d >>\nstream\n" % (head, len(body)) + body + b"\nendstream"


def _composite(placed: list[tuple[bytes, tuple[float, float], bytes]], loose: bytes = b"") -> bytes:
    """A 900 × 600 page that places form XObjects the way the composites do: per `(content,
    (dx, dy), clip)` one top-level `q <clip> W n 1 0 0 1 dx dy cm /Fk Do Q`. Each form is 300 ×
    600 with a Helvetica; `loose` is drawn after the groups, outside any."""
    groups = b"\n".join(
        b"q %s W n 1 0 0 1 %g %g cm /F%d Do Q" % (clip, dx, dy, k)
        for k, (_, (dx, dy), clip) in enumerate(placed)
    )
    font = 5 + len(placed)
    forms = [
        _stream(
            content,
            b"/Type /XObject /Subtype /Form /BBox [0 0 300 600] "
            b"/Resources << /Font << /F1 %d 0 R >> >>" % font,
        )
        for content, _, _ in placed
    ]
    xobjects = b" ".join(b"/F%d %d 0 R" % (k, 5 + k) for k in range(len(placed)))
    return _write(
        [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 600] /Resources << /XObject << "
            + xobjects
            + b" >> /Font << /F1 %d 0 R >> >> /Contents 4 0 R >>" % font,
            _stream(groups + b"\n" + loose),
            *forms,
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        ]
    )


def _sheet(word: bytes, lines: int = 40) -> bytes:
    """A placed sheet's drawing: strokes over its whole height, its name at (60, 300) and a
    title-block word at (60, 20), which the composites crop away."""
    strokes = b"\n".join(b"20 %d m 280 %d l S" % (30 + 13 * i, 40 + 13 * i) for i in range(lines))
    return (
        b"0.8 w\n"
        + strokes
        + b"\nBT /F1 14 Tf 60 300 Td (%s) Tj ET BT /F1 9 Tf 60 20 Td (TITLE) Tj ET" % word
    )


THREE = [
    (_sheet(b"ALPHA"), (0.0, 0.0), b"0 60 300 540 re"),
    (_sheet(b"BRAVO"), (300.0, 0.0), b"300 60 300 540 re"),
    (_sheet(b"CHARLIE"), (600.0, 0.0), b"600 60 300 200 re 600 260 30 340 re"),  # an L
]


def test_content_groups_are_the_top_level_q_blocks_or_nothing():
    raw = (
        b" q 1 0 0 1 5 5 cm /F0 Do Q\nq q 0 0 m 1 1 l S Q (a q in ) Tj Q % q\nq /OC /MC0 BDC EMC Q"
    )
    groups = plan_raster.content_groups(raw)
    assert groups is not None and [raw[a:b][:6] for a, b in groups] == [
        b"q 1 0 ",
        b"q q 0 ",
        b"q /OC ",
    ]
    assert raw[groups[1][0] : groups[1][1]].endswith(b"Tj Q")
    assert plan_raster.content_groups(b"0 0 0 rg q /F0 Do Q") is None  # a colour set outside
    assert plan_raster.content_groups(b"q /F0 Do Q 10 10 m 20 20 l S") is None  # drawn outside
    assert (
        plan_raster.content_groups(b"q /F0 Do Q Q") is None
        and plan_raster.content_groups(b"q q Q") is None
    )
    assert plan_raster.content_groups(b"q BI /W 1 /H 1 ID \x00Q q EI Q") is None  # an inline image
    assert plan_raster.content_groups(b"") == []


def _pixels(pdf: bytes, index: int = 0):
    return pdfium.PdfDocument(pdf)[index].render(scale=1.0).to_pil().convert("L")


def test_a_composite_is_counted_and_drawn_one_placed_sheet_at_a_time(monkeypatch):
    data = _composite(THREE)
    parts = plan_raster.PageParts(data)
    assert parts.split and len(parts.pages) == 3 and parts.pages == [1, 2, 3]
    doc = pdfium.PdfDocument(parts.data)
    assert len(doc) == 4 and all(doc[i].get_size() == (900, 600) for i in range(4))
    # every placed sheet: its form, 40 strokes and two text runs — the same count as the page whole
    assert parts.measure() == 3 * (1 + 40 + 2)
    assert all(lo < 60 and hi > 540 for lo, hi in parts.spans)  # the forms' own height
    by_parts = plan_raster.rasterise(data, dpi=72, parts=parts)

    monkeypatch.setattr(plan_raster, "split_page", lambda *_: None)
    whole = plan_raster.PageParts(data)
    assert not whole.split and whole.measure() == parts.objects
    as_whole = plan_raster.rasterise(data, dpi=72, parts=whole)
    assert (by_parts.width_px, by_parts.height_px, by_parts.tiles) == (900, 600, as_whole.tiles)
    diff = ImageChops.difference(_pixels(by_parts.pdf), _pixels(as_whole.pdf))
    assert max(i for i, n in enumerate(diff.histogram()) if n) <= 2  # the same picture
    picture = _pixels(by_parts.pdf)

    def dark(x, y):
        return min(picture.getpixel((x + i, y + j)) for i in (-1, 0, 1) for j in (-2, -1, 0, 1, 2))

    # the stroke that crosses y ≈ 107 px: drawn on the second sheet, cut by the third's clip
    assert dark(520, 107) < 200 and dark(820, 107) > 250


def test_the_floor_pdf_draws_a_heavy_sheet_part_by_part():
    """The floor PDF's plan snapshot reads the vector original of a rasterised sheet
    (`floor_pdf.sheet_raster`): the same picture as pdfium's own render, never the page whole."""
    from types import SimpleNamespace

    from app.jobs import floor_pdf

    data = _composite(THREE)
    want = pdfium.PdfDocument(data)[0].render(scale=1.5).to_pil().convert("L")
    got = plan_raster.render_parts(data, 1.5)
    assert got.size == want.size == (1350, 900)
    diff = ImageChops.difference(got.convert("L"), want)
    assert max(i for i, n in enumerate(diff.histogram()) if n) <= 2
    sheet = SimpleNamespace(sheet_pdf=data, sheet_heavy=True, ink=[], checks=[])
    heavy = floor_pdf.sheet_raster(sheet, 1.5)
    sheet.sheet_heavy = False
    light = floor_pdf.sheet_raster(sheet, 1.5)
    assert heavy.size == light.size and heavy.mode == light.mode == "RGBA"
    diff = ImageChops.difference(heavy.convert("L"), light.convert("L"))
    assert max(i for i, n in enumerate(diff.histogram()) if n) <= 2


def test_a_part_is_loaded_only_for_the_bands_it_reaches():
    low = (_sheet(b"LOW", lines=5), (0.0, 0.0), b"0 0 300 600 re")  # strokes up to y = 92
    data = _composite([low, THREE[1]])
    parts = plan_raster.PageParts(data)
    parts.measure()
    parts.spans[0] = (30.0, 92.0)  # as a form whose /BBox were its drawing's (the forms' are 600)
    assert parts.reaching(300, 600) == [parts.pages[1]]
    assert parts.reaching(0, 95) == parts.pages  # within the margin of both
    assert parts.reaching(105, 600) == [parts.pages[1]]


def test_a_page_that_draws_outside_its_groups_is_read_whole():
    data = _composite(THREE[:2], loose=b"0 0 1 rg 10 10 50 50 re f")
    parts = plan_raster.PageParts(data)
    assert not parts.split and parts.pages == [0]
    assert parts.measure() == 2 * (1 + 40 + 2) + 1
    single = plan_raster.PageParts(_composite(THREE[:1]))
    assert not single.split  # one group: nothing to take apart
    assert plan_raster.page_objects(_small_pdf()) == 0


def test_words_are_made_sheet_by_sheet_and_know_whether_the_page_shows_them():
    """`_PathSink` lets a placed sheet's characters go when the sheet ends; the words are
    pdfplumber's own, and a word under the crop (the title block) is kept but not `shown`."""
    data = _composite(THREE, loose=b"q BT /F1 12 Tf 400 580 Td (HEADER) Tj ET Q")
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        want = sorted(
            (w["text"], round(w["x0"], 2), round(w["top"], 2))
            for w in pdf.pages[0].extract_words(extra_attrs=["upright", "size"])
        )
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        page = pdf.pages[0]
        rings = pa._read_page(pdf, page)
        assert page.chars == []  # nothing left in the layout but what `take` already read
        words = pa._page_words(page)
    assert sorted((w.text, round(w.x0, 2), round(w.y0, 2)) for w in words) == want
    assert rings.paths == 120
    shown = {w.text: w.shown for w in words if w.text != "TITLE"}
    assert shown == {"ALPHA": True, "BRAVO": True, "CHARLIE": False, "HEADER": True}
    # CHARLIE at (660, 300) is in the corner its sheet's L-shaped clip leaves out
    assert [w.shown for w in words if w.text == "TITLE"] == [False, False, False]


# ------------------------------------------------------------------ the grid


def _bubbles(
    labels: list[tuple[str, float]], axis: str, ends=(300.0, 1450.0), size=19.0, shown=True
):
    """Two bubbles per label, at the two ends of its line: `axis` "col" = lines up the sheet."""
    out = []
    for label, pos in labels:
        m = pa.LABEL_RE.match(label)
        p = None if m else pa.PREFIXED_RE.match(label)
        core = (m or p).group("core")
        for end in ends:
            x, y = (pos, end) if axis == "col" else (end, pos)
            out.append(
                pa.Bubble(
                    label,
                    core,
                    "alpha" if core[0].isalpha() else "num",
                    "plain",
                    size,
                    x,
                    y,
                    p.group("prefix") if p else "",
                    shown,
                )  # fmt: skip
            )
    return out


IAH_COLS = [
    ("P17", 100),
    ("P18", 300),
    ("P1", 500),
    ("P2", 700),
    ("P3", 900),
    ("P2'", 1100),
    ("P1'", 1300),
    ("P19", 1500),
]
IAH_ROWS = [
    ("PA1", 440),
    ("PA", 500),
    ("PB", 700),
    ("PF5", 800),
    ("PC", 900),
    ("PB'", 1100),
    ("PA'", 1300),
]


def test_a_prefixed_grid_is_one_set_in_the_order_its_lines_stand():
    """IAH Terminal B: `P` in front of every label, the mirrored half primed, half-lines numbered
    — and the rows lettered. One set, labels as printed, columns the lines that run up the sheet."""
    bubbles = _bubbles(IAH_COLS, "col") + _bubbles(IAH_ROWS, "row")
    sets, taken = pa.find_grid_sets(bubbles)
    assert len(sets) == 1 and len(taken) == len(bubbles)
    [gs] = sets
    assert [c["label"] for c in gs["col_labels"]] == [label for label, _ in IAH_COLS]
    assert [r["label"] for r in gs["row_labels"]] == [label for label, _ in IAH_ROWS]
    assert gs["mode"] == "auto" and gs["angle"] == 0 and gs["name"] == "P17–P19 / PA1–PA'"
    assert pa.drawing_position(sets, 1000, 600) == "Grid P3-P2' / PA-PB"
    assert pa.drawing_position(sets, 1300, 800) == "Grid P1' / PF5"
    assert pa.drawing_position(sets, 0, 600) == "Grid West of P17 / PA-PB"
    assert pa.label_key("F5") == 6.5 and pa.label_key("A'") < pa.label_key("A'1") < pa.label_key(
        "B"
    )


def test_a_prefixed_word_is_no_grid_without_its_other_axis():
    words = [("OF", 300), ("ON", 700), ("OR", 1100), ("OS", 1500)]
    assert pa.find_grid_sets(_bubbles(words, "row") + _bubbles(IAH_COLS, "col"))[0] == []
    # … and the same prefix on both axes is what pairs them
    other = [("QA", 500), ("QB", 700), ("QC", 900), ("QD", 1100)]
    assert pa.find_grid_sets(_bubbles(other, "row") + _bubbles(IAH_COLS, "col"))[0] == []


def test_the_tower_style_still_reads_and_small_or_hidden_sets_do_not():
    cols = [("A", 300), ("B", 600), ("C", 900), ("D", 1200)]
    rows = [("1", 400), ("2", 800), ("3", 1200), ("4", 1600)]
    sets, _ = pa.find_grid_sets(_bubbles(cols, "col") + _bubbles(rows, "row"))
    assert [s["name"] for s in sets] == ["A–D / 1–4"]
    # three and three line up by chance on a dense sheet: not enough to be a grid
    assert pa.find_grid_sets(_bubbles(cols[:3], "col") + _bubbles(rows[:3], "row"))[0] == []
    # a sheet border's zone letters and numbers, cropped away on every placed sheet
    hidden = _bubbles(cols, "col", shown=False) + _bubbles(rows, "row", shown=False)
    assert pa.find_grid_sets(hidden)[0] == []
    # … while a grid whose bubbles are partly on a cropped margin still calibrates (06M)
    partly = _bubbles(cols, "col", shown=False) + _bubbles(rows, "row", shown=False)
    partly[0].shown = partly[-1].shown = True
    assert len(pa.find_grid_sets(partly)[0]) == 1


def test_a_label_ringed_dozens_of_times_is_a_symbol_not_a_grid_line():
    cols = [("A", 300), ("B", 600), ("C", 900), ("D", 1200)]
    rows = [("1", 400), ("2", 800), ("3", 1200), ("4", 1600)]
    grid = _bubbles(cols, "col") + _bubbles(rows, "row")
    # `N` beside every device: thirty of them, in pairs that happen to share the grid's lines
    noise = _bubbles([("N", 1500 + 40 * i) for i in range(15)], "col")
    sets, taken = pa.find_grid_sets(grid + noise)
    assert [s["name"] for s in sets] == ["A–D / 1–4"] and len(taken) == len(grid)
    few = _bubbles([("E", 1500)], "col")  # printed twice, in line: the grid's fifth column
    assert [s["name"] for s in pa.find_grid_sets(grid + few)[0]] == ["A–E / 1–4"]


# ------------------------------------------------------------------- the job


def _pid(data: bytes) -> int:
    return os.getpid()


def _die(data: bytes) -> None:
    os._exit(137)  # what the kernel's OOM kill looks like from outside


def _raises(data: bytes) -> None:
    raise pa.SheetTooLarge("too many characters")


def test_a_large_pdf_gets_a_process_of_its_own(monkeypatch):
    assert plan_stage.run(_pid, b"small") == os.getpid()
    monkeypatch.setattr(plan_stage, "ISOLATE_MIN_BYTES", 4)
    assert plan_stage.run(_pid, b"large") != os.getpid()
    with pytest.raises(pa.SheetTooLarge, match="too many characters"):
        plan_stage.run(_raises, b"large")  # what the stage raises is raised here
    with pytest.raises(plan_stage.StageDied):
        plan_stage.run(_die, b"large")  # the child is gone, the worker is not
    assert plan_stage.run(_pid, b"large") != os.getpid()  # and the next stage runs


def test_the_job_runs_its_stages_in_child_processes(session, store, factory, monkeypatch):
    monkeypatch.setattr(plan_stage, "ISOLATE_MIN_BYTES", 0)
    project_id, level, _ = _project_with_level(session)
    batch = _run(session, store, factory, project_id, level, _composite(THREE), name="c.pdf")
    assert batch.job_state == "done", batch.stats
    [sheet] = batch.stats["sheets"]
    assert sheet["words"] == 6 and sheet["objects"] == 129 and sheet["raster"] is None


def test_a_stage_that_runs_out_of_memory_fails_the_batch_not_the_worker(
    session, store, factory, monkeypatch
):
    project_id, level, _ = _project_with_level(session)

    def dies(fn, data, *a, **kw):
        raise plan_stage.StageDied(fn.__name__)

    monkeypatch.setattr(plan_stage, "run", dies)
    batch = _run(session, store, factory, project_id, level, _small_pdf(), name="big.pdf")
    assert batch.job_state == "failed"
    assert batch.stats["error"].startswith("the server ran out of memory on this sheet (text pass)")
    assert "traceback" not in batch.stats and "finished_at" in batch.stats
    session.expire_all()
    assert session.get(Level, level.id).display_sheet_id is None
    monkeypatch.undo()
    again = _run(session, store, factory, project_id, level, _small_pdf() + b"\n%2\n", name="b.pdf")
    assert again.job_state == "done", again.stats


def test_the_sheet_is_read_with_no_lock_and_no_transaction(
    session, store, factory, engine, monkeypatch
):
    """2026-12-02 on the Droplet: the job locked the project's row, then read the sheet for half
    an hour; the next upload's commit waited on that lock (and, on the event loop, stopped the
    API). While the job reads, another session takes the project's lock at once, queues a second
    upload, and no session of the database is in a transaction."""
    project_id, level, user = _project_with_level(session)
    level_id, user_id = level.id, user.id
    real = plans.read_sheets
    during: dict[str, object] = {}

    def reading(data, *a, **kw):
        with Session(engine) as other:
            other.execute(text("SET lock_timeout = '2s'"))
            during["in_transaction"] = other.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()"
                    " AND state = 'idle in transaction' AND pid <> pg_backend_pid()"
                )
            )
            # what a push does first (`Push.run`), and what `nowait` refuses under a held lock
            other.scalars(
                select(Project).where(Project.id == project_id).with_for_update(nowait=True)
            ).one()
            other.rollback()
            second = plans.create_sheet_batch(
                other,
                store,
                project_id=project_id,
                level_id=level_id,
                sheet_kind="source",
                filename="second.pdf",
                data=_small_pdf(2),
                user=other.get(User, user_id),
            )
            during["second"] = second.id
        return real(data, *a, **kw)

    monkeypatch.setattr(plans, "read_sheets", reading)
    first = plans.create_sheet_batch(
        session,
        store,
        project_id=project_id,
        level_id=level_id,
        sheet_kind="display",
        filename="first.pdf",
        data=_small_pdf(),
        user=user,
    )
    first_id = first.id
    session.rollback()  # this test's own session out of the way: no transaction of its own
    assert runner.run_batch(factory, store, first_id, job=plans.import_sheets) == "done"
    assert during["in_transaction"] == 0
    session.expire_all()
    assert session.get(ImportBatch, during["second"]).job_state == "queued"
    monkeypatch.undo()
    assert plans.run_queued(factory, store) == ["done"]  # the second upload, in its turn
    session.expire_all()
    assert session.get(Level, level_id).display_sheet_id is not None  # the first one's sheet


def test_a_level_moved_while_the_sheet_was_read_fails_the_batch(
    session, store, factory, monkeypatch
):
    """The write step reads the level again under the lock; what was true before the read may
    not be after it."""
    project_id, level, _ = _project_with_level(session)
    level_id = level.id
    real = plans.read_sheets
    other_project, _, _ = _project_with_level(session, "07")

    def moved(data, *a, **kw):
        session.execute(
            text("UPDATE level SET project_id = :p WHERE id = :i"),
            {"p": other_project, "i": level_id},
        )
        session.commit()
        return real(data, *a, **kw)

    monkeypatch.setattr(plans, "read_sheets", moved)
    batch = _run(session, store, factory, project_id, level, _small_pdf(), name="x.pdf")
    assert batch.job_state == "failed" and "unknown level" in batch.stats["error"]


def test_no_route_runs_on_the_event_loop():
    """Every route is a plain `def`, so FastAPI runs it in the thread pool: a commit that waits
    on a lock holds one thread, never the loop that answers everyone (`/health` included).
    `POST /imports` was `async def` and committed there (T230)."""
    on_loop = [
        f"{sorted(r.methods)} {r.path}"
        for r in app.routes
        if isinstance(r, APIRoute) and inspect.iscoroutinefunction(r.endpoint)
    ]
    assert on_loop == []


# -------------------------------------------------------- the sheet itself

heavy = pytest.mark.skipif(
    not IAH_L1.exists() or not os.environ.get("FIELD_SURVEY_HEAVY"),
    reason=f"needs {IAH_L1} and FIELD_SURVEY_HEAVY=1 (a ten-minute read; CLAUDE.md §6)",
)


@heavy
def test_iah_level_01_is_read_whole(monkeypatch):
    """The sheet that stopped the server: 5.84 million page objects in 55 placed sheets, read
    as the worker reads it (both stages in child processes). On the PC, 2026-12-02: the text
    pass 9 min at 0.44 GB (1.6 GB before), the raster under 0.6 GB (2.06 GB before)."""
    [r] = plans.read_sheets(IAH_L1.read_bytes(), "display", pa.DEFAULT_PATTERNS, frozenset())
    a = r.analysis
    assert a.stats["paths"] == 5_729_604 and a.stats["words"] == 34_874
    assert r.raster is not None and r.raster.pdf is not None
    assert r.raster.objects == 5_843_147 and r.raster.stats["raster"]["parts"] == 77
    assert r.raster.stats["raster"]["px"] == [18990, 13165]
    assert [s["name"] for s in a.grid_sets] == ["P17–P29 / PA1–PA'1"]
    [gs] = a.grid_sets
    assert gs["mode"] == "auto" and len(gs["col_labels"]) == 31 and len(gs["row_labels"]) == 27
    assert pa.drawing_position(a.grid_sets, 2000, 3000) == "Grid P3-P4 / PA-PB"


def test_the_text_pass_keeps_the_names_the_riser_gives_its_symbols_units(session):
    """T239 (D338): a Foundry symbol's tag (`B9-B13`, `B5-B6,B8`, `A15`) names its units, and the
    plan prints each unit's name at it — those words are kept as tags for the project."""
    from app import projects
    from app.auth import upsert_user
    from app.ids import uuid7
    from app.models import DraftDevice

    assert plans.unit_names("B9-B13") == ["B9", "B10", "B11", "B12", "B13"]
    assert plans.unit_names("B5-B6,B8") == ["B5", "B6", "B8"]
    assert plans.unit_names("A4.5,A9.5,A12") == ["A4.5", "A9.5", "A12"]
    assert plans.unit_names(None) == [] and plans.unit_names("A15") == ["A15"]
    user = upsert_user(session, "Landry")
    out = projects.create_project(
        session, projects.ProjectIn(name="IAH names", levels=[projects.LevelIn(level="02")]), user
    )
    project_id = uuid.UUID(out.id)
    for tag, state in (
        ("B9-B11", "accepted"),
        ("A15", "accepted"),
        ("C1", "rejected"),
        (None, "accepted"),
    ):
        ref = {"kind": "riser_symbol", **({"tag": tag} if tag else {})}
        session.add(
            DraftDevice(
                id=uuid7(), project_id=project_id, model="UFMP8", qty=1, state=state, source_ref=ref
            )
        )
    session.flush()
    assert plans.project_unit_names(session, project_id) == frozenset({"B9", "B10", "B11", "A15"})
    assert plans.project_unit_names(session, uuid.uuid4()) == frozenset()
