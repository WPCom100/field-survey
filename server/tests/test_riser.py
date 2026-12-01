"""Riser extraction (T43, PLAN §7.3, TP-9): `fixtures/riser.pdf` end to end — the bands and
levels of both sheets, the devices and bubbles of sheet 001, the rack output labels, the merge
with the BOM's drafts (D28, D10), the master cross-check (D30), the job with and without the
Claude API (recorded answers in `tests/golden/riser_claude.json`), and the `/imports` route."""

from __future__ import annotations

import json
import uuid
from collections import Counter

import pytest
from conftest import HDR, SERVER_DIR
from sqlalchemy import select
from test_bom import IAH_DRAFTS
from test_seed_import import FIXTURE as MASTER
from test_seed_import import import_file

from app import claude as claude_api
from app import ocr, projects
from app.auth import upsert_user
from app.ids import uuid7
from app.jobs import bom, riser, runner
from app.jobs import bom_extract as bx
from app.jobs import riser_extract as rx
from app.jobs import riser_grid as rg
from app.models import (
    Blob,
    DraftCable,
    DraftDevice,
    ImportBatch,
    Level,
    Op,
    Placeholder,
    ReviewItem,
    Vocab,
)

FIXTURE = SERVER_DIR.parent / "fixtures" / "riser.pdf"
BOM = SERVER_DIR.parent / "fixtures" / "BOM.pdf"
MASTER_OPS = SERVER_DIR.parent / "fixtures" / "master-ops.json"
GOLDEN = SERVER_DIR / "tests" / "golden" / "riser_claude.json"

needs_fixture = pytest.mark.skipif(
    not FIXTURE.exists(), reason=f"golden fixture missing: {FIXTURE} (CLAUDE.md §6)"
)
needs_bom = pytest.mark.skipif(not BOM.exists(), reason=f"golden fixture missing: {BOM}")
needs_master_ops = pytest.mark.skipif(
    not MASTER_OPS.exists(), reason=f"golden fixture missing: {MASTER_OPS}"
)
needs_master = pytest.mark.skipif(not MASTER.exists(), reason=f"golden fixture missing: {MASTER}")
needs_ocr = pytest.mark.skipif(
    not ocr.available(), reason="tesseract is not installed (the BOM's page 3 needs it)"
)

TOWER_LEVELS = ("B2", "B1", "01", "02", "03", "04", "06", "06M")
SHEET_001_LEVELS = ["12", "11", "10", "09", "06", "04", "03", "02", "01", "B1", "B2"]
SHEET_002_LEVELS = {
    "23",
    "24",
    "25",
    "26",
    "27",
    "28",
    "14",
    "15",
    "16",
    "17",
    "18",
    "19",
    "20",
    "21",
    "22",
}


@pytest.fixture(scope="module")
def riser_pdf() -> bytes:
    if not FIXTURE.exists():
        pytest.skip(f"golden fixture missing: {FIXTURE} (CLAUDE.md §6)")
    return FIXTURE.read_bytes()


@pytest.fixture(scope="module")
def analysed(riser_pdf) -> rx.Riser:
    return rx.analyse(riser_pdf)


def tower_target(**kw) -> rx.Target:
    return rx.Target(levels={c: uuid7() for c in TOWER_LEVELS}, file="riser.pdf", **kw)


def band(r: rx.Riser, level: str) -> rx.Band:
    return next(b for b in r.sheets[0].bands if b.level_code == level)


def devs(r: rx.Riser, level: str) -> list[rx.Device]:
    return r.sheets[0].band_devices(band(r, level))


def dev(r: rx.Riser, level: str, model: str, name: str | None = None) -> rx.Device:
    return next(d for d in devs(r, level) if d.model == model and (name is None or d.name == name))


def recorded_client() -> claude_api.Claude:
    """Replays `tests/golden/riser_claude.json`; records live answers with `RISER_RECORD=1`."""
    return claude_api.Claude(recorder=claude_api.recorder_from_env(GOLDEN))


# ------------------------------------------------------------ the sheets


@needs_fixture
def test_bands_and_levels_of_both_sheets(analysed):
    s1, s2 = analysed.sheets
    assert (s1.drawing, s1.has_text, s1.columns) == ("001", True, 1)
    assert [b.level_code for b in s1.bands] == SHEET_001_LEVELS
    assert all(b.level_source == "text" for b in s1.bands)  # the outlined LEVEL 03 reads too
    assert all(abs(b.x0 - 1010) < 3 and abs(b.x1 - 1798) < 3 for b in s1.bands)
    assert all(b.bottom - b.top > 150 for b in s1.bands)
    # sheet 002 is outlined into curves: two columns of bands, nothing readable without vision
    assert (s2.drawing, s2.has_text, s2.columns) == ("002", False, 2)
    assert [b.column for b in s2.bands].count(0) == 6 and [b.column for b in s2.bands].count(1) == 9
    assert all(b.level_code is None for b in s2.bands) and not s2.devices and not s2.bubbles
    assert analysed.stats()["sheets"][1]["bands"][0]["bbox"][2] > 700


@needs_fixture
def test_sheet_001_devices_by_band(analysed):
    """Every device count on B2–06 matches the drawing (Phase 1f §3) — and the master's
    Devices tab for the floors it surveyed."""
    r = analysed
    # level 01: two 48-relay panels with their cards, the rack, UFMP4 ×7, the touchscreen, the chain
    l01 = devs(r, "01")
    pb = dev(r, "01", "ERP48-FT-481P", "CT01LCPB")
    assert pb.role == "relay_panel" and pb.model_raw == "ERP-FT-481P"
    assert pb.category == "Power Distribution"  # T115: the role's D196 category
    assert [(a["model"], a["qty"]) for a in pb.accessories] == [("ERP-FT-LVD", 2), ("ERP-RTO", 1)]
    assert dev(r, "01", "ERP48-FT-481P", "CT01LCPA").qty == 1
    rack = dev(r, "01", "ERN4-RM-120")
    assert rack.role == "equipment_rack" and rack.name == rx.RACK_NAME
    assert rack.category == "Equipment Panels"
    comps = {a["model"] for a in rack.accessories}
    assert {"P-ACP", "P-SPM-E", "MOSAIC MSCX-10 SHOW CONTROLLER", "24-PORT PATCH PANEL"} <= comps
    assert all(a["role"] == "component" for a in rack.accessories)
    assert dev(r, "01", "UFMP4").qty == 7 and dev(r, "01", "UFMP4").qty_source == "qty"
    assert dev(r, "01", "P-TS7-E").role == "touchscreen"
    assert sum(1 for d in l01 if d.role == "ebdk") == 2
    assert {d.category for d in l01 if d.role == "ebdk"} == {"Emergency Equipment"}
    counts = {(d.model, d.qty) for d in l01 if d.role in ("station", "sensor")}
    assert counts == {("P-DOC-C-LR", 1), ("PI1002", 5), ("PI1004", 2), ("PI1104", 15)}
    assert all(d.extraction == "text" and d.confidence == rx.TEXT_CONFIDENCE for d in l01)
    # level 06: CT06LCPA is a Foundry panel, CT06LCPB a 24-relay panel; the mezzanine rack
    assert dev(r, "06", "UFMP8", "CT06LCPA").role == "foundry_panel"
    assert [
        (a["model"], a["qty"]) for a in dev(r, "06", "ERP24-FT-241P", "CT06LCPB").accessories
    ] == [("ERP-FT-LVD", 1), ("ERP-RTO", 1)]
    assert dev(r, "06", "ERN4-RM-120").qty == 1
    assert {(d.model, d.qty) for d in devs(r, "06") if d.role in ("station", "sensor")} == {
        ("P-DOC-C-LR", 7),
        ("PI1002", 7),
    }
    # level 04: the partition sensor, the switch-mount sensor, an NSPS in its enclosure
    l04 = {(d.model, d.qty) for d in devs(r, "04")}
    assert {
        ("UHCI-WM", 1),
        ("P-DOC-SM2", 2),
        ("P-DOC-C-LR", 4),
        ("P-LS", 1),
        ("PI1002", 10),
        ("PI1004", 2),
        ("PI1104", 4),
        ("UFMP8", 1),
        ("P-NSPS-D", 1),
    } <= l04
    assert dev(r, "04", "P-NSPS-D").model_raw == "P-NSPS-DIN"
    # level 03: 13 ceiling sensors (the BOM says 11 LR + 2 SR; the survey found 9 — a conflict)
    assert dev(r, "03", "P-DOC-C-LR").qty == 13
    assert {(d.model, d.qty) for d in devs(r, "03") if d.role == "station"} == {
        ("PI1002", 8),
        ("PI1004", 1),
        ("PI1104", 10),
    }
    assert dev(r, "03", "UFMP4").qty == 2
    # B1: the wall sensors the BOM calls P-DOC-W-WD
    assert dev(r, "B1", "P-DOC-W").qty == 8 and dev(r, "B1", "P-DOC-C-LR").qty == 13
    assert dev(r, "B1", "ERP24-FT-241P", "CTB1LCPB").role == "relay_panel"
    # NSPS enclosures: `2 - P-NSPS-DIN` on 09 and 10, `1 -` on 11
    assert dev(r, "10", "P-NSPS-D").qty == 2 and dev(r, "11", "P-NSPS-D").qty == 1
    # Phase 1f: pooled BOM totals equal the riser's placements on B2–12
    all_devs = r.sheets[0].devices
    assert sum(1 for d in all_devs if d.model == "ERP24-FT-241P") == 9
    assert sum(1 for d in all_devs if d.model == "ERP48-FT-481P") == 6
    assert sum(d.qty for d in all_devs if d.role == "ebdk") == 15
    assert sum(1 for d in all_devs if d.model == "UFMP8" and d.name) == 5  # + the loose one on 04
    assert len(all_devs) == 93


@needs_fixture
def test_bubbles_and_rack_output_labels(analysed):
    r = analysed
    s1 = r.sheets[0]
    assert Counter(b.code for b in s1.bubbles) == {
        "X": 46,
        "N": 5,
        "F": 3,
        "P": 15,
        "NG": 1,
        "UV": 1,
    }
    assert s1.unison_links == 41  # chain links between device types, not runs
    assert all(
        b.fragments >= rx.BUBBLE_MIN_FRAGMENTS and b.extraction == "text" for b in s1.bubbles
    )
    assert all(b.bbox[2] > 15 and b.bbox[3] > 8 for b in s1.bubbles)
    labelled = {(b.band.level_code, b.code, b.output_label) for b in s1.bubbles if b.output_label}
    assert labelled == {
        ("01", "X", "DMX TO B3A CANYON"),
        ("01", "X", "DMX TO C13A OCULUS"),
        ("01", "X", "DMX TO D1 ED COLUMN CAPITAL"),
        ("01", "N", "TO WALTER TOWER ETC P-CCS"),
        ("01", "F", "TO EQUIP RACK LEVEL 06"),
        ("06", "X", "DMX/KINET TO B3B ELEV CORE C FIX"),
        ("06", "X", "DMX/KINET TO B7 STAIR A FIX"),
        ("06", "X", "SPARE DMX OUT"),
        ("06", "N", "TO ERn4 LEVEL 16"),
        ("06", "F", "TO EQUIP RACK LEVEL 28"),
        ("06", "F", "TO EQUIP RACK LEVEL 01"),
    }
    assert sum(1 for b in s1.bubbles if b.output_label == "SPARE DMX OUT") == 2
    assert sum(1 for b in s1.bubbles if b.output_label == "TO ERn4 LEVEL 16") == 2
    assert [b.code for b in s1.band_bubbles(band(r, "04")) if b.code == "UV"] == ["UV"]
    # a crop for the model: ≤ 2000 px, pixel boxes inside it
    crop = rx.band_crop(FIXTURE.read_bytes(), s1, band(r, "01"))
    assert crop.width_px <= rx.CROP_MAX_PX and crop.height_px <= rx.CROP_MAX_PX
    for b in s1.band_bubbles(band(r, "01")):
        x, y, w, h = crop.to_px(b.bbox)
        assert 0 <= x < crop.width_px and 0 <= y < crop.height_px and w > 0 and h > 0
    assert crop.to_pt(crop.to_px(b.bbox)) == pytest.approx(b.bbox, abs=1.0)
    assert rx.column_overview(FIXTURE.read_bytes(), s1, band(r, "01")).startswith(b"\x89PNG")
    prompt = rx.band_prompt(s1, band(r, "01"), crop, list(TOWER_LEVELS))
    assert "d1: CT01LCPB" in prompt and "label 'DMX TO B3A CANYON'" in prompt
    assert "12, 11, 10, 09, 06, 04, 03, 02, 01, B1, B2" in prompt


def test_model_lines_written_backwards_or_passing_through():
    """T108 follow-up: a line the model writes arrow-first (from the feed note to the device)
    gets the device as its near end; a trunk that touches no device on the band is not a line
    there (it is asked about on the band whose device it leaves)."""
    b = rx.Band(page=2, column=0, index=0, top=0.0, bottom=100.0, x0=0.0, x1=500.0)
    panel = rx.Device(
        id="new-1",
        band=b,
        role="relay_panel",
        category="Power Distribution",
        model="ERP24-FT-241P",
        model_raw="ERP-FT-241P",
        name="CT22LCPA",
        qty=1,
        qty_source="model",
        accessories=[],
        bbox=[10.0, 10.0, 60.0, 80.0],
        label="CT22LCPA",
        extraction="model",
        confidence=0.85,
    )
    sheet = rx.Sheet(2, "002", 3000.0, 2000.0, False, [b], [panel], [], 0, 1)
    crop = rx.Crop(b"", 1.0, 0.0, 0.0, 500, 100)
    line = dict.fromkeys(("to_level_code", "label", "note"))
    data = {
        "unlabelled_lines": [
            {
                **line,
                "line_id": "new-l1",
                "bbox": [20, 90, 10, 10],
                "from_device": None,
                "from_label": "(24) 20A. 120V. FEED CIRCUITS",
                "to_device": "new-1",
                "to_label": None,
                "code_guess": "120V",
                "confidence": 0.95,
            },
            {
                **line,
                "line_id": "new-l2",
                "bbox": [400, 0, 2, 100],
                "from_device": None,
                "from_label": "trunk from levels below",
                "to_device": None,
                "to_label": "Relay panel",
                "to_level_code": "23",
                "code_guess": "X",
                "confidence": 0.6,
            },
        ]
    }
    rx.apply_answer(sheet, b, crop, data)
    assert [ln.id for ln in sheet.lines] == ["new-l1"]  # the pass-through is dropped
    ln = sheet.lines[0]
    assert (ln.from_device, ln.from_label, ln.to_device) == ("new-1", None, None)
    assert ln.to_label == ln.label == "(24) 20A. 120V. FEED CIRCUITS"
    assert ln.guess == "120V" and ln.guess_confidence == rx.MODEL_CONFIDENCE_CAP
    res = rx.build(rx.Riser([sheet]), tower_target())
    (c,) = res.cables
    # a feed: From its source To the panel (T204, D300 (3)); the printed text is the source's
    assert "endpoint:unresolved" not in c.conflicts and c.to_label == "CT22LCPA"
    assert c.from_label == "(24) 20A. 120V. FEED CIRCUITS"
    assert [(x["side"], x["kind"]) for x in c.candidates if x["side"] in ("from", "to")] == [
        ("to", "draft_device"),
        ("from", "placeholder"),
    ]


def _one_device_band(name: str, model: str, role: str, category: str) -> tuple:
    b = rx.Band(page=2, column=0, index=0, top=0.0, bottom=100.0, x0=0.0, x1=500.0)
    dev = rx.Device(
        id="new-1",
        band=b,
        role=role,
        category=category,
        model=model,
        model_raw=model,
        name=name,
        qty=1,
        qty_source="model",
        accessories=[],
        bbox=[10.0, 10.0, 60.0, 80.0],
        label=name,
        extraction="model",
        confidence=0.85,
    )
    sheet = rx.Sheet(2, "002", 3000.0, 2000.0, False, [b], [dev], [], 0, 1)
    return b, sheet, rx.Crop(b"", 1.0, 0.0, 0.0, 500, 100)


def test_feeds_read_from_their_source():
    """T204 (D300 (3)): Landry's Review draft "From EBDK To 120v Power" is backward — a feed
    comes From the source power To the device. The EBDK's feed line, guessed 120V, is now a draft
    From `120v Power` To the EBDK; a 277V or 208V feed From its own placeholder; a load-circuit
    line (D221) and a 0-10V leader still From the device."""
    line = dict.fromkeys(("to_level_code", "label", "note", "to_device", "from_label"))

    def build(name, model, role, category, label, guess):
        b, sheet, crop = _one_device_band(name, model, role, category)
        item = {**line, "line_id": "new-l1", "bbox": [20, 90, 10, 10], "from_device": "new-1"}
        item.update(to_label=label, label=label, code_guess=guess, confidence=0.8)
        rx.apply_answer(sheet, b, crop, {"unlabelled_lines": [item]})
        res = rx.build(rx.Riser([sheet]), tower_target())
        (c,) = res.cables
        ends = {x["side"]: x for x in c.candidates if x["side"] in ("from", "to")}
        return c, ends, {p.label: p for p in res.placeholders}

    # the case Landry saw: the EBDK's normal-power feed
    c, ends, placeholders = build(
        "EBDK", "EBDK", "ebdk", "Emergency Equipment", "NORMAL POWER", "120V"
    )
    assert (ends["from"]["kind"], ends["from"]["label"]) == ("placeholder", "120v Power")
    assert (ends["to"]["kind"], ends["to"]["label"]) == ("draft_device", "EBDK")
    assert ends["from"]["id"] == str(placeholders["120v Power"].id)
    assert placeholders["120v Power"].kind == "power"
    assert (c.from_label, c.to_label) == ("NORMAL POWER", "EBDK")
    assert c.code is None and "code:unknown" in c.conflicts  # still a question (D192)
    assert "endpoint:unresolved" not in c.conflicts
    # 277V and 208V printed alone: their own source placeholders
    assert rx.label_guess("(2) 20A. 277V. FEED CIRCUITS") == "277V"
    assert rx.label_guess("208V 3PH FEED") == "208V"
    assert rx.label_guess("UP TO (8) 20A 120-277V") == "120V"  # a range reads as 120V, as before
    assert rx.label_guess("120/208V 3PH") is None  # which leg is not said
    for code in ("277V", "208V"):
        c, ends, placeholders = build(
            "CT05LCPA", "ERP24", "relay_panel", "Power Distribution", f"{code} FEED", code
        )
        assert (ends["from"]["label"], ends["to"]["label"]) == (f"{code[:3]}v Power", "CT05LCPA")
        assert placeholders[f"{code[:3]}v Power"].kind == "power"
    # not feeds: a 0-10V leader and a load-circuit line stay From the device
    c, ends, _ = build(
        "CT05LCPA", "ERP24", "relay_panel", "Power Distribution", "TO 0-10V CONTROL", "0-10V"
    )
    assert (ends["from"]["label"], ends["to"]["label"]) == ("CT05LCPA", "Fixtures")
    c, ends, _ = build(
        "CT05LCPA", "ERP24", "relay_panel", "Power Distribution", "TO LOAD CKTS", "120V"
    )
    assert (ends["from"]["label"], ends["to"]["label"]) == ("CT05LCPA", "Fixtures")
    assert (c.from_label, c.to_label) == ("CT05LCPA", "TO LOAD CKTS")


def test_panic_runs_start_at_the_ebdk():
    """T206 (D300 (6)): "The only device that creates a panic output is the EBDK". A panic bubble
    the model reads from the relay panel to the EBDK is drafted From the EBDK To the panel; one it
    reads the right way round stays so; a panic run between two other devices keeps the drawing's
    order (no third-party source is guessed from the riser: its far end comes from the drawing,
    D294)."""
    b, sheet, crop = _one_device_band("CT06LCPA", "ERP24", "relay_panel", "Power Distribution")
    ebdk = rx.Device(
        id="new-2",
        band=b,
        role="ebdk",
        category="Emergency Equipment",
        model="EBDK",
        model_raw="EBDK",
        name=None,
        qty=1,
        qty_source="model",
        accessories=[],
        bbox=[100.0, 10.0, 40.0, 40.0],
        label="EBDK",
        extraction="model",
        confidence=0.85,
    )
    sheet.devices.append(ebdk)

    def draft(frm: str, to: str):
        sheet.bubbles.clear()
        item = {"bubble_id": "new-b1", "code": "P", "from_device": frm, "to_device": to}
        item.update(bbox=[70, 20, 10, 6], confidence=0.8)
        rx.apply_answer(sheet, b, crop, {"cables": [item]})
        (c,) = rx.build(rx.Riser([sheet]), tower_target()).cables
        ends = {x["side"]: x["label"] for x in c.candidates if x["side"] in ("from", "to")}
        return c, ends

    for frm, to in (("new-1", "new-2"), ("new-2", "new-1")):
        c, ends = draft(frm, to)
        assert c.code == "P"
        assert (c.from_label, c.to_label) == ("EBDK", "CT06LCPA")
        assert ends == {"from": "EBDK", "to": "CT06LCPA"}
        assert "endpoint:unresolved" not in c.conflicts
    # neither end an EBDK: as drawn
    ebdk.role, ebdk.label = "relay_panel", "CT06LCPB"
    c, ends = draft("new-1", "new-2")
    assert ends == {"from": "CT06LCPA", "to": "CT06LCPB"}


def test_trunk_labels_resolve_by_role():
    """T115: `TO RELAY PANEL LEVEL 06` / `TO EQUIP RACK LEVEL 06` name the device of that role on
    the level (`device_on`), whatever its category text says."""
    b = rx.Band(page=1, column=0, index=0, top=0.0, bottom=100.0, x0=0.0, x1=500.0)
    b.level_code = "06"

    def device(n: int, role: str, category: str | None, name: str) -> rx.Device:
        return rx.Device(
            id=f"d{n}",
            band=b,
            role=role,
            category=category,
            model="M",
            model_raw="M",
            name=name,
            qty=1,
            qty_source="one",
            accessories=[],
            bbox=[10.0 * n, 10.0, 5.0, 5.0],
            label=name,
            extraction="text",
            confidence=0.9,
            draft_id=uuid7(),
        )

    # both `Power Distribution`: only the role tells the relay panel from the Foundry panel
    foundry = device(1, "foundry_panel", "Power Distribution", "CT06LCPA")
    relay = device(2, "relay_panel", "Power Distribution", "CT06LCPB")
    rack = device(3, "equipment_rack", "Equipment Panels", rx.RACK_NAME)
    sheet = rx.Sheet(1, "001", 3000.0, 2000.0, True, [b], [foundry, relay, rack], [], 0, 1)
    bld = rx._Build(rx.Riser([sheet]), tower_target())
    assert bld.device_on("06", "relay_panel") is relay
    _, lvl, far = bld.resolve_label("TO RELAY PANEL LEVEL 06")
    assert (lvl, far["kind"], far["id"]) == ("06", "draft_device", str(relay.draft_id))
    _, _, far = bld.resolve_label("TO EQUIP RACK LEVEL 06")
    assert far["id"] == str(rack.draft_id)
    assert bld.resolve_label("TO NSPS LEVEL 06")[2] is None  # no NSPS on 06


def test_far_end_labels_resolve_to_placeholders_and_levels():
    t = tower_target(placeholders={"B3A Canyon": uuid7(), "Spare DMX out": uuid7()})
    b = rx._Build(rx.Riser([]), t)
    label, lvl, far = b.resolve_label("DMX TO B3A CANYON")
    assert (label, lvl) == ("B3A Canyon", None) and far["id"] == str(t.placeholders["B3A Canyon"])
    label, lvl, far = b.resolve_label("DMX/KINET TO B3B ELEV CORE C FIX")
    assert label == "B3B Elev Core C fixture" and far["kind"] == "placeholder"
    assert rx.fixture_label("D1 ED COLUMN CAPITAL") == "D1 ED Column Capital"
    assert rx.fixture_label("B7 STAIR A FIX") == "B7 Stair A fixture"
    assert b.resolve_label("SPARE DMX OUT")[2]["id"] == str(t.placeholders["Spare DMX out"])
    assert b.resolve_label("TO WALTER TOWER ETC P-CCS")[0] == "Walter Tower ETC P-CCS"
    label, lvl, far = b.resolve_label("TO EQUIP RACK LEVEL 06")
    assert (label, lvl, far) == ("Equipment Rack 18U Level 06", "06", None)  # no rack draft yet
    label, lvl, far = b.resolve_label("TO ERn4 LEVEL 16")
    assert (label, lvl, far["kind"], far["label"]) == ("Level 16", "16", "placeholder", "Level 16")
    assert b.resolve_label("TO RELAY PANEL LEVEL 20")[1] == "20"
    assert b.resolve_label("Something else", "03") == ("Something else", "03", None)
    assert {p.label for p in b.placeholders} == {
        "B3B Elev Core C fixture",
        "Walter Tower ETC P-CCS",
        "Level 16",
        "Level 20",
    }
    assert {p.kind for p in b.placeholders} == {"fixture_run", "external", "level_not_in_scope"}
    assert (
        rx.level_order_key("B2")
        < rx.level_order_key("B1")
        < rx.level_order_key("01")
        < rx.level_order_key("06")
        < rx.level_order_key("06M")
        < rx.level_order_key("07")
    )
    assert rx.model_key("P-DOC-C-SR") == rx.model_key("P-DOC-C-LR") and rx.model_key(
        "P-NSPS-D-KIT"
    ) == rx.model_key("P-NSPS-DIN")


# ----------------------------------------------------------------- build


@needs_fixture
def test_build_without_a_bom_or_endpoints(analysed):
    """The deterministic drafts alone: every symbol a draft, every run a cable (a run drawn
    with a bubble at each end once, T107), the rack's labelled outputs resolved by their
    labels, the rest by tracing their lines; what neither resolves is flagged (D11)."""
    t = tower_target()
    res = rx.build(analysed, t)
    assert len(res.drafts) == len(analysed.sheets[0].devices) == 93
    assert not res.edits and not res.deletions and res.merged == 0
    assert all(
        "source:riser_only" not in d.conflicts for d in res.drafts
    )  # no BOM to disagree with
    on_06 = [d for d in res.drafts if d.level_code == "06"]
    assert {d.model for d in on_06 if "level:06/06M" in d.conflicts} == {
        "UFMP8",
        "ERP24-FT-241P",
        "ERN4-RM-120",
        "EBDK",
    }
    assert all(d.level_id == t.levels["06"] for d in on_06)
    off = [d for d in res.drafts if d.level_code == "12"]
    assert off and all(d.level_id is None and d.level_basis == "riser_band" for d in off)
    assert all(d.level_basis == "riser_band" and d.extraction == "text" for d in res.drafts)
    row = next(d for d in res.drafts if d.name == "CT01LCPB").row()
    json.dumps(row, default=str)
    assert row["source_ref"]["kind"] == "riser_symbol" and row["source_ref"]["sheet"] == "001"
    assert row["source_ref"]["level_code"] == "01" and row["source_ref"]["band"] == "p1c0b8"
    assert row["accessories"][0]["role"] == "accessory" and row["state"] == "proposed"
    assert row["confidence"] == 0.9 and row["candidates"] is None
    nsps = next(d for d in res.drafts if d.level_code == "03" and d.role == "nsps")
    assert nsps.category == "Equipment" and nsps.row()["role"] == "nsps"
    assert "network:no_N_run" in nsps.conflicts
    assert {f["check"] for f in res.findings} == {"network_run"}
    # cables: one per run; the labelled outputs resolved, the rest traced but two
    runs = [c for c in res.cables if c.source_ref["kind"] == "riser_bubble"]
    assert len(runs) == RUNS_001 and Counter(c.code for c in runs)["X"] == 46 - TWINS_001
    assert all(c.code is None for c in res.cables if c not in runs)  # the lines (D192)
    labelled = [c for c in runs if c.source_ref["label"]]
    assert len(labelled) == 13 and all(c.confidence == rx.LABEL_CONFIDENCE for c in labelled)
    canyon = next(c for c in labelled if c.source_ref["label"] == "DMX TO B3A CANYON")
    assert canyon.to_label == "B3A Canyon" and canyon.level_id == t.levels["01"]
    assert [c["side"] for c in canyon.candidates] == ["to", "from"]
    assert (
        canyon.candidates[0]["kind"] == "placeholder"
        and canyon.candidates[1]["label"] == rx.RACK_NAME
    )
    assert canyon.from_label == rx.RACK_NAME and not canyon.conflicts
    to06 = next(c for c in labelled if c.source_ref["label"] == "TO EQUIP RACK LEVEL 06")
    assert to06.to_level_id == t.levels["06"] and to06.to_label == "Equipment Rack 18U Level 06"
    assert to06.candidates[0]["kind"] == "draft_device"  # the rack draft on band 06
    to16 = next(c for c in labelled if c.source_ref["label"] == "TO ERn4 LEVEL 16")
    assert to16.to_level_id is None and to16.candidates[0]["label"] == "Level 16"
    # panic starts at the EBDK (T206, D300 (6)): every traced panic run is drafted From its EBDK
    # To the panel, though the trace (and the prompts) read it from the panel
    panic = [c for c in runs if c.code == "P"]
    assert len(panic) == 15
    for c in panic:
        frm = [x for x in c.candidates if x["side"] == "from"]
        # the device first; a level not in scope adds its `Level nn` after it
        to = [x for x in c.candidates if x["side"] == "to"]
        assert (c.from_label, [x["label"] for x in frm]) == ("EBDK", ["EBDK"]), c.source_ref
        assert to[0]["kind"] == "draft_device" and to[0]["label"] == c.to_label != "EBDK"
    rest = [c for c in runs if not c.source_ref["label"] and not c.source_ref.get("traced")]
    assert len(rest) == 2  # through CT02LCPB's bubbles, which have no vector ink
    assert all("endpoint:unresolved" in c.conflicts and c.confidence == 0 for c in rest)
    assert {p.label for p in res.placeholders} == {
        "Level 09",  # traced runs' far ends on levels the project lacks
        "Level 10",
        "Level 11",
        "Level 12",
        "Fixtures",  # a 0-10V line's far end (D194)
        "120v Power",  # a 120V feed's
        "B3A Canyon",
        "C13A Oculus",
        "D1 ED Column Capital",
        "Walter Tower ETC P-CCS",
        "B3B Elev Core C fixture",
        "B7 Stair A fixture",
        "Spare DMX out",
        "Level 16",
        "Level 28",
    }
    crow = canyon.row()
    json.dumps(crow, default=str)
    assert (
        crow["origin"] == "riser"
        and crow["qty"] == 1
        and crow["source_ref"]["kind"] == "riser_bubble"
    )
    stats = res.stats()
    assert stats["cable_drafts"] == RUNS_001 + LINE_DRAFTS_001 and stats["placeholders_added"] == 15
    assert sum(1 for c in runs if "endpoint:unresolved" in c.conflicts) == 2
    assert stats["endpoints_traced"] == RUNS_001 - 13 - 2 and stats["twins_folded"] == TWINS_001
    assert stats["cables_unknown_code"] == LINE_DRAFTS_001
    assert "None" not in stats["cables_by_code"]
    assert sum(stats["cables_by_code"].values()) == RUNS_001


LINES_001 = 99
"""Lines with no bubble on sheet 001 (D192): per band the load arrows, the 0-10V leaders, the
feed arrows, the EBDK sense feeds, the NSPS / rack feeds and the trunk runs out of the band."""

LINE_DRAFTS_001 = LINES_001 - 1
"""The lines drafted: all but B2's l96, the line B1's Unison chain lands on B2's P-NSPS-DIN by,
seen from the NSPS — the landing's, not a cable of its own (T211, D301)."""


RUNS_001 = 56
"""Runs on sheet 001: 71 bubbles, 15 of them the far end of a run another bubble starts (T107)."""

TWINS_001 = 15


@needs_fixture
def test_runs_traced_to_their_far_ends(analysed, riser_pdf):
    """Endpoints by line tracing (T107): a bubble's line followed through the joined ink to
    the device box it reaches, on its band or another; a run drawn with a bubble at each end
    is one run; the model is told what is resolved and cannot change it."""
    s1 = analysed.sheets[0]
    sheet = analysed.stats()["sheets"][0]
    assert sheet["bubbles"] == 71 and sheet["traced"] == 56 and sheet["twins"] == TWINS_001
    by = {(b.band.level_code, b.id): b for b in s1.bubbles}

    def name(b: rx.Bubble, side: str) -> str | None:
        d = next((x for x in s1.band_devices(b.band) if x.id == getattr(b, f"{side}_device")), None)
        return d.name or d.model if d else None

    # 12's LCPB down the trunk to 11's LCPB: the bubble at 11 is the same run, folded into 12's
    b1, b6 = by[("12", "b1")], by[("11", "b6")]
    assert b1.endpoint_source == "trace" and b1.confidence == rx.TRACE_CONFIDENCE
    assert name(b1, "from") == "CT12LCPB" and b1.to_ref.name == "CT11LCPB"
    assert b1.to_level_code == "11" and b1.via == ["b6"]
    assert b1.twin is b6 and b6.merged_into == "b1"
    # the model read these at 0.45-0.5 as "Equipment rack 06" / "Relay panel 03"
    b38 = by[("04", "b38")]
    assert name(b38, "from") == "CT04LCPA" and b38.to_ref.model == "UFMP4"
    assert b38.to_level_code == "03" and b38.twin.id == "b40"
    b4 = by[("11", "b4")]
    assert name(b4, "from") == "UFMP4" and b4.to_ref.name == rx.RACK_NAME and not b4.twin
    assert b4.to_level_code == "06"
    # in-band: the trace reads a panic run from the panel to its EBDK, as its prompts and their
    # recorded answers quote it (the draft turns it round, T206); the rack's network to the
    # touchscreen
    b3 = by[("12", "b3")]
    assert (name(b3, "from"), name(b3, "to")) == ("CT12LCPB", "EBDK")
    assert all(
        b.endpoint_source == "trace" and name(b, "to") == "EBDK"
        for b in s1.bubbles
        if b.code == "P"
    )
    b64 = by[("01", "b64")]
    assert {name(b64, "from"), name(b64, "to")} == {rx.RACK_NAME, "P-TS7-E"}
    # the rack's labelled outputs keep their labels; CT02LCPB's bubbles have no vector ink, so
    # those two runs stop beside it and the model is told so
    assert all(not b.endpoint_source for b in s1.bubbles if b.output_label)
    b45 = by[("03", "b45")]
    assert b45.endpoint_source is None and b45.from_device is None
    assert b45.trace_hint == "reaches d1; stops 26 pt from CT02LCPB (level 02)"
    # the prompts: resolved bubbles are marked, the hint is given
    crop = rx.band_crop(riser_pdf, s1, band(analysed, "11"))
    prompt = rx.band_prompt(s1, band(analysed, "11"), crop, list(TOWER_LEVELS))
    assert "- b6: X, " in prompt and "RESOLVED: the other end of b1's run" in prompt
    assert "RESOLVED: traced from d4 to Equipment Rack 18U on level 06" in prompt
    assert "do not return it" in prompt
    crop3 = rx.band_crop(riser_pdf, s1, band(analysed, "03"))
    p3 = rx.band_prompt(s1, band(analysed, "03"), crop3, list(TOWER_LEVELS))
    assert "trace: reaches d1; stops 26 pt from CT02LCPB (level 02)" in p3


@needs_fixture
def test_a_cross_floor_run_is_one_draft_with_its_far_level(analysed):
    """T211, D300 (15): the DMX run from B1's Echo relay panel down to B2's, drawn with a chip
    at each end, is one draft (D2, D206) on B1 whose far end is B2's panel, `to_level_id` B2 —
    what the iPad lists it under B2 by. A run drawn with a chip at its source only (B1's DMX up
    to the rack on 01, B2's network up to it) carries its far level the same way."""
    t = tower_target()
    res = rx.build(analysed, t)
    drafts = {d.id: d for d in res.drafts}
    b1b2 = [c for c in res.cables if c.code == "X" and c.level_code == "B1" and c.to_level_id]
    down = next(c for c in b1b2 if c.source_ref["bubble"] == "b68")
    assert down.level_id == t.levels["B1"] and down.to_level_id == t.levels["B2"]
    assert (down.from_label, down.to_label) == ("CTB1LCPB", "CTB2LCPB")
    assert down.source_ref["twin"]["bubble"] == "b71" and not down.conflicts
    ends = {x["side"]: x for x in down.candidates}
    assert drafts[uuid.UUID(ends["from"]["id"])].level_code == "B1"
    to = drafts[uuid.UUID(ends["to"]["id"])]
    assert (to.name, to.level_code, to.level_id) == ("CTB2LCPB", "B2", t.levels["B2"])
    # the chip at B2 is that run's other end: no second draft from B2
    assert not any(c.source_ref.get("bubble") == "b71" for c in res.cables)
    assert not any(
        c.level_code == "B2" and c.code == "X" and c.to_level_id == t.levels["B1"]
        for c in res.cables
    )
    # a chip at the source only: the far level all the same
    up = next(c for c in b1b2 if c.source_ref["bubble"] == "b66")
    assert up.to_level_id == t.levels["01"] and up.to_label == rx.RACK_NAME
    net = next(c for c in res.cables if c.source_ref.get("bubble") == "b69")
    assert net.level_id == t.levels["B2"] and net.to_level_id == t.levels["01"]


@needs_fixture
def test_unison_landings(analysed):
    """T211 (D301; Landry: record the landing, no cable): every `U` chip's line is followed;
    the chip whose trace reaches one NSPS or rack lands its band's chain there. B1 has no
    host of its own: its chain runs down to B2's P-NSPS-DIN. The landings ride on the host's
    draft (`source_ref.unison`); no cable draft is made for them, and B2's line with no bubble
    that is B1's landing seen from the NSPS (l96) is folded into it."""
    s1 = analysed.sheets[0]
    got = {ld.band.level_code: ld for ld in s1.landings}
    assert list(got) == SHEET_001_LEVELS  # one per band, in band order
    assert {k: (ld.host.band.level_code, ld.host.role) for k, ld in got.items()} == {
        **{k: (k, "nsps") for k in ("12", "11", "10", "09", "04", "03", "02", "B2")},
        "06": ("06", "equipment_rack"),  # into the rack's P-ACP
        "01": ("01", "equipment_rack"),
        "B1": ("B2", "nsps"),
    }
    b1, b2 = got["B1"], got["B2"]
    assert b1.host is b2.host and b1.host.model == "P-NSPS-D"
    assert b1.lines == ["l96"] and next(ln for ln in s1.lines if ln.id == "l96").landing == b1.id
    assert sum(1 for ln in s1.lines if ln.landing) == 1
    assert got["03"].chips == 2 and got["02"].chips == 2  # two chips of each reach its NSPS
    assert analysed.stats()["sheets"][0]["unison_landings"] == 11
    assert analysed.sheets[1].landings == []  # no text layer: nothing traced (the model's)
    # the build: on the host's draft, never a cable
    t = tower_target()
    res = rx.build(analysed, t)
    nsps = next(d for d in res.drafts if d.level_code == "B2" and d.role == "nsps")
    land = nsps.row()["source_ref"]["unison"]
    json.dumps(land)
    assert [(u["level_code"], u["level_id"]) for u in land] == [
        ("B1", str(t.levels["B1"])),
        ("B2", str(t.levels["B2"])),
    ]
    assert land[0]["kind"] == "riser_unison" and land[0]["chip"] == b1.id
    assert land[0]["lines"] == ["l96"] and land[0]["traced"] and land[0]["bbox"] == b1.bbox
    assert land[0]["band"] == b1.band.key and land[0]["sheet"] == "001"
    rack01 = next(d for d in res.drafts if d.level_code == "01" and d.role == "equipment_rack")
    assert [u["level_code"] for u in rack01.source_ref["unison"]] == ["01"]
    off = next(d for d in res.drafts if d.level_code == "12" and d.role == "nsps")
    assert off.source_ref["unison"][0]["level_id"] is None  # 12 is not a project level
    assert sum(len(d.source_ref.get("unison", [])) for d in res.drafts) == 11
    assert not any(c.code == "U" for c in res.cables)
    assert not any(c.source_ref.get("line") == "l96" for c in res.cables)
    stats = res.stats()["unison_landings"]
    assert {(x["level"], x["host_level"]) for x in stats} >= {("B1", "B2"), ("B2", "B2")}
    assert len(stats) == 11


def test_a_landing_on_a_bom_draft():
    """A host that met a BOM draft (D28) carries the landing on that draft's source_ref, beside
    the riser symbol the merge put there."""
    b, sheet, _ = _one_device_band("", "P-NSPS-D", "nsps", "Equipment")
    b.level_code = "03"
    dev = sheet.devices[0]
    sheet.landings = [rx.Landing(id="u1", band=b, bbox=[1, 2, 3, 4], host=dev)]
    r = rx.Riser([sheet])
    levels = {"03": uuid.uuid4()}
    bom = rx.BomDraft(
        id=uuid.uuid4(),
        level_id=levels["03"],
        level_code="03",
        level_basis="venue",
        model="P-NSPS-D",
        candidates=[],
        qty=1,
        name=None,
        accessories=[],
        source_ref={"kind": "bom_line", "page": 2, "line": 7},
        conflicts=[],
        confidence=0.9,
        venue="Level 3",
    )
    res = rx.build(r, rx.Target(levels=levels, bom=[bom]))
    assert not res.drafts and res.merged == 1
    ref = next(e.now for e in res.edits if e.draft_id == bom.id and e.field == "source_ref")
    assert ref["kind"] == "bom_line" and ref["riser"]["kind"] == "riser_symbol"
    assert [(u["level_code"], u["chip"]) for u in ref["unison"]] == [("03", "u1")]


@needs_fixture
def test_model_answers_beside_a_trace(riser_pdf):
    """The model cannot change a traced run, and a bubble it adds at a run's other end is that
    run, not a second cable: CT02LCPB's bubble (no vector ink) names b45's far end."""
    r = rx.analyse(riser_pdf)  # mutated below
    s1 = r.sheets[0]
    b03, b02 = band(r, "03"), band(r, "02")
    crop3, crop2 = rx.band_crop(riser_pdf, s1, b03), rx.band_crop(riser_pdf, s1, b02)
    b41 = next(b for b in s1.bubbles if b.id == "b41")
    before = (b41.from_device, b41.to_device, b41.confidence)
    rx.apply_answer(
        s1,
        b03,
        crop3,
        {
            "cables": [
                # a traced bubble and its folded twin: ignored
                {
                    "bubble_id": "b41",
                    "code": "X",
                    "from_device": "d2",
                    "to_device": "d1",
                    "confidence": 0.6,
                },
                {
                    "bubble_id": "b43",
                    "code": "X",
                    "from_device": "d2",
                    "to_label": "Relay panel",
                    "to_level_code": "02",
                    "confidence": 0.6,
                },
                # the hinted run: the model's reading
                {
                    "bubble_id": "b45",
                    "code": "X",
                    "from_device": "d1",
                    "to_label": "Relay panel",
                    "to_level_code": "02",
                    "confidence": 0.6,
                },
            ],
            "unlabelled_lines": [],
        },
    )
    assert (b41.from_device, b41.to_device, b41.confidence) == before
    b45 = next(b for b in s1.bubbles if b.id == "b45")
    assert b45.endpoint_source == "model" and b45.to_ref is None
    n = len(s1.bubbles)
    ct02 = next(d for d in s1.band_devices(b02) if d.name == "CT02LCPB")
    rx.apply_answer(
        s1,
        b02,
        crop2,
        {
            "cables": [
                # b45's other end, as the model adds it on band 02
                {
                    "bubble_id": "new-b1",
                    "code": "X",
                    "from_device": ct02.id,
                    "to_label": "Relay panel",
                    "to_level_code": "03",
                    "bbox": [0, 0, 10, 10],
                    "confidence": 0.5,
                },
                # a traced bubble's box under a new id
                {
                    "bubble_id": "new-b2",
                    "code": "X",
                    "from_device": "d2",
                    "bbox": crop2.to_px(next(b for b in s1.bubbles if b.id == "b48").bbox),
                    "to_label": "Relay panel",
                    "to_level_code": "03",
                    "confidence": 0.5,
                },
                # a bubble nobody listed: added
                {
                    "bubble_id": "new-b3",
                    "code": "X",
                    "from_device": ct02.id,
                    "to_device": "d3",
                    "bbox": [5, 5, 20, 10],
                    "confidence": 0.8,
                },
            ],
            "unlabelled_lines": [],
        },
    )
    assert len(s1.bubbles) == n + 1 and s1.bubbles[-1].id == "new-b3"
    assert b45.to_ref is ct02 and b45.to_label == "CT02LCPB"
    res = rx.build(r, tower_target())
    c45 = next(c for c in res.cables if c.source_ref.get("bubble") == "b45")
    assert c45.from_label == "CT03LCPB" and c45.to_label == "CT02LCPB"
    assert any(x["side"] == "to" and x["label"] == "CT02LCPB" for x in c45.candidates)
    assert c45.to_level_id is not None and "endpoint:low_confidence" in c45.conflicts
    # the model naming a device outright on another level links it (`_named`)
    assert rx._named(s1, "ct02lcpb", "02") is ct02 and rx._named(s1, "CT02LCPB", "03") is None


@needs_fixture
def test_lines_with_no_bubble(analysed):
    """T108: every connecting line the riser draws without a bubble is found on the text sheet,
    with the text at its free end and a guess from that text; none of them carries a bubble."""
    s1 = analysed.sheets[0]
    assert len(s1.lines) == LINES_001 and not analysed.sheets[1].lines  # 002: the model's
    assert all(ln.extraction == "text" and ln.endpoint_source == "geometry" for ln in s1.lines)
    l03 = {ln.id: ln for ln in s1.band_lines(band(analysed, "03"))}
    names = {d.id: d.name or d.label for d in devs(analysed, "03")}
    ascii_ = lambda s: "".join(ch for ch in s or "" if ch.isascii())[:12]  # noqa: E731 (1Ø)
    got = Counter((names[ln.from_device], ascii_(ln.label), ln.leaves_band) for ln in l03.values())
    assert got == Counter(
        {
            ("CT03LCPB", "TO LOAD CKTS", False): 1,
            ("CT03LCPA", "TO LOAD CKTS", False): 1,
            ("CT03LCPB", "(2)#16 AWG S", False): 1,
            ("CT03LCPA", "(2)#16 AWG S", False): 1,
            ("CT03LCPB", "(24) 20A. 12", False): 1,  # the triple feed arrow is one line
            ("CT03LCPA", "(24) 20A. 12", False): 1,
            ("UFMP4", "TO LOAD", False): 1,
            ("UFMP4", "1, 2 WIRE + ", False): 1,
            ("EBDK", "4-WIRE 20A M", False): 2,
            ("PARADIGM P-NSPS-DIN", "1, 2 WIRE + ", False): 1,
            ("PARADIGM P-NSPS-DIN", "", True): 1,  # up the trunk to level 04
        }
    )
    guesses = Counter(ln.guess for ln in s1.lines)
    n120 = GUESS_120V + LOADS_001
    assert guesses == {"0-10V": 14, "120V": n120, None: LINES_001 - 14 - n120}
    assert all(ln.guess_confidence == rx.LABEL_GUESS_CONFIDENCE for ln in s1.lines if ln.guess)
    # a load-circuit line is 120V to Fixtures (D221): the relay panels' TO LOAD CKTS and the
    # Foundry panels' TO LOAD, nothing else
    loads = [ln for ln in s1.lines if ln.guess_reason == "load"]
    assert len(loads) == LOADS_001 and all(ln.guess == "120V" for ln in loads)
    assert {ln.label for ln in loads} == {"TO LOAD CKTS", "TO LOAD"}
    assert sum(1 for ln in l03.values() if ln.guess_reason == "load") == 3
    # the prompt lists them for the model
    crop = rx.band_crop(FIXTURE.read_bytes(), s1, band(analysed, "03"))
    prompt = rx.band_prompt(s1, band(analysed, "03"), crop, list(TOWER_LEVELS))
    assert "Lines with no bubble" in prompt and "text 'TO LOAD CKTS'" in prompt
    assert ", leaves the band" in prompt
    # as drafts: no code, `code:unknown`, the guess a candidate and the library's far end
    t = tower_target()
    res = rx.build(analysed, t)
    lines = [c for c in res.cables if c.source_ref["kind"] == "riser_line"]
    assert len(lines) == LINE_DRAFTS_001  # B2's l96 is B1's Unison landing (T211)
    assert all(c.code is None and "code:unknown" in c.conflicts for c in lines)
    ctl = next(
        c for c in lines if c.from_label == "CT03LCPB" and "0-10V" in (c.source_ref["label"] or "")
    )
    row = ctl.row()
    json.dumps(row, default=str)
    assert row["code"] is None and row["level_id"] == t.levels["03"]
    assert {"side": "code", "value": "0-10V", "confidence": 0.5, "source": "label"} in row[
        "candidates"
    ]
    to = next(c for c in row["candidates"] if c["side"] == "to")
    assert to["kind"] == "placeholder" and to["label"] == "Fixtures"
    fixtures = to
    assert row["source_ref"]["line"] and row["source_ref"]["bbox"][2] > 0
    # the load lines on 03 carry the guess and the Fixtures placeholder; still a question (D194)
    loads03 = [
        c
        for c in lines
        if c.level_code == "03" and (c.source_ref["label"] or "") in ("TO LOAD CKTS", "TO LOAD")
    ]
    assert sorted(c.from_label for c in loads03) == ["CT03LCPA", "CT03LCPB", "UFMP4"]
    for load in loads03:
        assert load.code is None and "code:unknown" in load.conflicts
        assert {
            "side": "code",
            "value": "120V",
            "confidence": 0.5,
            "source": "label",
            "reason": "load",
        } in load.candidates
        to = [c for c in load.candidates if c["side"] == "to"]
        assert len(to) == 1 and to[0]["kind"] == "placeholder" and to[0]["label"] == "Fixtures"
        assert to[0]["id"] == fixtures["id"]  # the one Fixtures placeholder, as the 0-10V's
        assert "endpoint:unresolved" not in load.conflicts
        assert load.to_label == load.source_ref["label"]  # what the riser reads stays
    assert res.stats()["code_guesses"]["0-10V"] == 14
    assert res.stats()["code_guesses"]["120V"] == GUESS_120V + LOADS_001
    # every feed line reads From its source To the device it leaves (T204, D300 (3))
    feeds = [
        c
        for c in lines
        if any(
            x["side"] == "code" and x["value"] == "120V" and "reason" not in x for x in c.candidates
        )
    ]
    assert len(feeds) == GUESS_120V
    for c in feeds:
        sides = {x["side"]: x for x in c.candidates if x["side"] in ("from", "to")}
        assert (sides["from"]["kind"], sides["from"]["label"]) == ("placeholder", "120v Power")
        assert sides["to"]["kind"] == "draft_device" and c.to_label == sides["to"]["label"]
        assert c.from_label == c.source_ref["label"] or c.from_label == "120v Power"


GUESS_120V = 35
"""Feed arrows under the panels, the UFMP 100-277V and the NSPS / rack 120V feeds."""


LOADS_001 = 25
"""Load-circuit arrows on sheet 001 (D221): 15 relay panels' `TO LOAD CKTS`, 10 Foundry
panels' (UFMPs' and the LCPAs') `TO LOAD`."""


def _no_ocr(_pdf: bytes, _page: int, **_kw) -> list[ocr.Word]:
    return []


def bom_drafts(levels: dict[str, uuid.UUID]) -> list[rx.BomDraft]:
    """The BOM's text pages as `BomDraft`s (page 3 — levels 01 and 02 — needs OCR and is
    left out, so this stays deterministic on every machine)."""
    lines, _ = bx.parse(BOM.read_bytes(), _no_ocr)
    res = bx.build(lines, bx.Target(levels=levels))
    out = []
    for d in res.drafts:
        row = d.row()
        out.append(
            rx.BomDraft(
                id=uuid7(),
                level_id=d.level_id,
                level_code=d.level_code,
                model=d.model,
                candidates=list(d.candidates),
                qty=d.qty,
                level_basis=d.level_basis,
                venue=row["source_ref"].get("venue"),
                accessories=list(d.accessories),
                source_ref=row["source_ref"],
                conflicts=list(d.conflicts),
                confidence=d.confidence,
                name=None,
            )
        )
    return out


@needs_fixture
@needs_bom
def test_build_merges_with_the_bom(analysed):
    """D28 / D10: one draft per device carrying both sources; pooled BOM lines placed by the
    riser; a differing count is a conflict the reviewer settles."""
    t = tower_target()
    t.bom = bom_drafts(t.levels)
    # the OCR page's `PI1004 1` on Level 1 (Phase 1f: BOM 1 / riser 2 / master 2), by hand
    pi1004 = rx.BomDraft(
        uuid7(),
        t.levels["01"],
        "01",
        "PI1004",
        ["PI1004"],
        1,
        "venue",
        "FLOOR 1",
        [],
        {"kind": "bom_line", "page": 3, "line": 60, "venue": "FLOOR 1"},
        [],
        0.85,
        None,
    )
    t.bom.append(pi1004)
    res = rx.build(analysed, t)
    by_id = {b.id: b for b in t.bom}
    # pooled lines whose riser placements add up are replaced by per-level drafts
    deleted = {by_id[d.draft_id].model for d in res.deletions}
    assert {"ERP24-FT-241P", "ERP48-FT-481P", "EBDK", "UFMP8", "P-TS7-E"} <= deleted
    assert all("Placed by the riser" in d.reason for d in res.deletions)
    erp24 = [d for d in res.drafts if d.model == "ERP24-FT-241P"]
    assert len(erp24) == 9 and all(d.source_ref["bom"]["venue"] == "Level B2 - 12" for d in erp24)
    assert all(d.level_basis == "riser_band" and "qty:bom≠riser" not in d.conflicts for d in erp24)
    assert {d.level_code for d in erp24} == {"B2", "B1", "02", "03", "04", "06"}
    ts = next(d for d in res.drafts if d.model == "P-TS7-E")
    assert (
        ts.level_code == "01" and ts.source_ref["bom"]["venue"] == "Link to P-CCS in other building"
    )
    # the option cards pooled over the venue's ERP lines agree with the riser's card lines
    assert not any(f["check"] == "option_cards" for f in res.findings)
    # pooled sensors of the upper floors (sheet 002, unread here) stay as they are
    upper = [
        b
        for b in t.bom
        if b.level_basis == "pooled_venue" and b.venue in ("Level 14 - 28", "Level 16, 22")
    ]
    assert {b.model for b in upper} >= {"P-DOC-C-LR", "P-LS", "PI1002"}
    assert all(
        b.id not in {e.draft_id for e in res.edits} | {d.draft_id for d in res.deletions}
        for b in upper
    )
    # the pooled lines the riser places only in part (floors 09 / 10 / 01 / 02 are on the OCR
    # page, left out here) stay beside their per-level drafts, both flagged
    partial = next(f for f in res.findings if f["check"] == "pooled_total" and f["model"] == "P-LS")
    assert partial["riser"] > 0 and partial["riser"] != partial["bom"]
    conf_now = {e.draft_id: e.now for e in res.edits if e.field == "conflicts"}
    pls = next(b for b in t.bom if b.model == "P-LS" and b.venue == partial["venue"])
    assert "qty:bom≠riser" in conf_now[pls.id]
    assert all(
        "qty:bom≠riser" in d.conflicts
        for d in res.drafts
        if d.source_ref.get("bom", {}).get("draft_id") == str(pls.id)
    )
    # same-level merges: both sources on the BOM draft, no riser draft
    merged_ids = {e.draft_id for e in res.edits}
    l03_sensors = [b for b in t.bom if b.level_code == "03" and b.model.startswith("P-DOC-C")]
    assert len(l03_sensors) == 2 and all(b.id in merged_ids for b in l03_sensors)
    refs = {e.draft_id: e.now for e in res.edits if e.field == "source_ref"}
    lr = next(b for b in l03_sensors if b.model == "P-DOC-C-LR")
    assert refs[lr.id]["kind"] == "bom_line" and refs[lr.id]["riser"]["qty"] == 13
    assert refs[lr.id]["riser"]["shared_with"] == [str(o.id) for o in l03_sensors if o is not lr]
    conf = {e.draft_id: e.now for e in res.edits if e.field == "conflicts"}
    assert lr.id not in conf or "qty:bom≠riser" not in conf[lr.id]  # 11 + 2 = 13: counts agree
    assert not any(d.model.startswith("P-DOC-C") and d.level_code == "03" for d in res.drafts)
    # the known conflict: Level 1 PI1004, BOM 1 vs riser 2
    assert "qty:bom≠riser" in conf[pi1004.id]
    assert any(
        f == {"check": "qty", "level": "01", "model": "PI1004", "bom": 1, "riser": 2}
        for f in res.findings
    )
    # the BOM's `Level 5` rack is on 06M; the riser's band 06 rack merges into it, no level flag
    rack = next(b for b in t.bom if b.model == "ERN4-RM-120" and b.level_code == "06M")
    assert rack.id in merged_ids and "level:06/06M" not in conf.get(rack.id, [])
    assert not any(d.model == "ERN4-RM-120" and d.level_code == "06" for d in res.drafts)
    # names: the riser's panel tag becomes the Device name on a merged draft (D10)
    names = {e.draft_id: e.now for e in res.edits if e.field == "name"}
    # the Tower's panels are pooled (riser drafts, named at birth); the BOM's two racks get theirs
    assert len(names) == 2 and set(names.values()) == {rx.RACK_NAME}
    assert all(d.name for d in erp24)
    # riser-only (no BOM line on that level): flagged for the reviewer
    riser_only = [d for d in res.drafts if "source:riser_only" in d.conflicts]
    assert {d.level_code for d in riser_only} >= {"01", "02"}  # the OCR page's floors
    # + the OCR floors' partial placements
    assert res.merged > 10 and res.split >= 9 + 6 + 15 + 5 + 1
    stats = res.stats()
    assert stats["bom_deleted"] == len(res.deletions) and stats["pooled_split"] == res.split


@needs_fixture
@needs_master_ops
@needs_bom
def test_tp9_device_keys_and_the_master_cross_check(analysed):
    """TP-9: ≥ 50 of the master's (level, model) keys come out of BOM + riser; the two known
    quantity conflicts are raised (Level 1 PI1004 BOM ≠ riser; Level 3 sensors riser ≠ master)."""
    ops = json.loads(MASTER_OPS.read_text(encoding="utf-8"))["ops"]
    levels = {
        o["entity_id"]: o["payload"]["level"]
        for o in ops
        if o["entity_kind"] == "level" and o["kind"] == "create"
    }
    master = [
        rx.MasterDevice(
            levels[o["payload"]["level_id"]], o["payload"]["device"], o["payload"].get("category")
        )
        for o in ops
        if o["entity_kind"] == "device" and o["kind"] == "create" and o["payload"].get("device")
    ]
    keys = sorted({(m.level_code, m.device) for m in master})
    assert len(keys) == 57
    t = tower_target(master=master)
    t.bom = bom_drafts(t.levels)
    res = rx.build(analysed, t)
    found: set[tuple[str, str]] = set()
    for d in analysed.sheets[0].devices:
        if d.band.level_code:
            found.add((d.band.level_code, (d.name or d.model).upper()))
            found.add((d.band.level_code, rx.model_key(d.model)))
    for b in t.bom:
        if b.level_code:
            found.add((b.level_code, rx.model_key(b.model)))
            for c in b.candidates:
                found.add((b.level_code, rx.model_key(c)))

    def hit(level: str, device: str) -> bool:
        fam = level[:-1] if level.endswith("M") else level
        return any(
            (lv, k) in found for lv in (level, fam) for k in (device.upper(), rx.model_key(device))
        )

    misses = [k for k in keys if not hit(*k)]
    assert len(keys) - len(misses) >= 50, misses
    assert misses == [
        ("04", "Partition sensors")
    ]  # the BOM's AD-C18 parts under UHCI-WM (Phase 1f)
    # the master cross-check (D30): Level 3 sensors 13 on the riser, 9 found on site
    conflicts = {(c.level_code, c.model): (c.riser_qty, c.master_qty) for c in res.conflicts}
    assert conflicts[("03", "P-DOC-C-LR")] == (13, 9)
    assert (
        "01",
        "PI1004",
    ) not in conflicts  # riser 2 = master 2 (the BOM's 1 is the other conflict)
    assert all(c.level_id == t.levels[c.level_code] for c in res.conflicts)
    assert len(res.conflicts) <= 6, conflicts


# ------------------------------------------------------------------ the job


def _project(session, codes=TOWER_LEVELS) -> tuple[uuid.UUID, dict[str, Level]]:
    levels = [
        projects.LevelIn(
            level=c, split_of="06" if c == "06M" else None, share_with="06" if c == "06M" else None
        )
        for c in codes
    ]
    out = projects.create_project(
        session, projects.ProjectIn(name="Tower", levels=levels), upsert_user(session, "Landry")
    )
    pid = uuid.UUID(out.id)
    rows = {lv.level: lv for lv in session.scalars(select(Level).where(Level.project_id == pid))}
    return pid, rows


def _run(session, store, factory, project_id, data, client, name="riser.pdf"):
    batch = riser.create_riser_batch(
        session,
        store,
        project_id=project_id,
        filename=name,
        data=data,
        user=upsert_user(session, "Landry"),
    )
    state = runner.run_batch(
        factory, store, batch.id, job=lambda s, st, b: riser.import_riser(s, st, b, client=client)
    )
    session.expire_all()
    batch = session.get(ImportBatch, batch.id)
    assert state == batch.job_state, batch.stats
    return batch


@needs_fixture
def test_riser_job_without_a_claude_key(session, store, factory):
    """No key, no recording: the deterministic drafts land, cables wait for the reviewer, the
    stats say Claude was unavailable (D11: an import never blocks)."""
    project_id, levels = _project(session)
    client = claude_api.Claude(api_key="", recorder=None)
    assert not client.available()
    batch = _run(session, store, factory, project_id, FIXTURE.read_bytes(), client)
    assert batch.job_state == "done", batch.stats
    s = batch.stats
    assert s["claude"].startswith("unavailable") and s["claude_bands"] is None
    assert s["levels"] == SHEET_001_LEVELS and s["device_drafts"] == 93
    assert s["cable_drafts"] == RUNS_001 + LINE_DRAFTS_001
    assert s["cables_unknown_code"] == LINE_DRAFTS_001
    assert s["placeholders_added"] == 15 and s["sheets"][0]["unlabelled_lines"] == LINES_001
    assert s["endpoints_traced"] == 41 and s["sheets"][0]["twins"] == TWINS_001
    rows = session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all()
    assert len(rows) == 93 and all(
        r.state == "proposed" and r.import_batch_id == batch.id for r in rows
    )
    assert all(
        r.source_ref["kind"] == "riser_symbol" and r.source_ref["file"] == "riser.pdf" for r in rows
    )
    assert {r.level_id for r in rows if r.source_ref["level_code"] == "01"} == {levels["01"].id}
    # B1's and B2's Unison land on B2's NSPS (T211): on its draft, stored as written
    nsps = next(r for r in rows if r.source_ref["level_code"] == "B2" and r.role == "nsps")
    assert [(u["level_code"], u["level_id"]) for u in nsps.source_ref["unison"]] == [
        ("B1", str(levels["B1"].id)),
        ("B2", str(levels["B2"].id)),
    ]
    assert len(s["unison_landings"]) == 11
    cables = session.scalars(select(DraftCable).where(DraftCable.project_id == project_id)).all()
    assert len(cables) == RUNS_001 + LINE_DRAFTS_001 and all(
        c.origin == "riser" and c.state == "proposed" for c in cables
    )
    unknown = [c for c in cables if c.code is None]
    assert len(unknown) == LINE_DRAFTS_001 and all(
        c.conflicts and "code:unknown" in c.conflicts for c in unknown
    )
    canyon = next(c for c in cables if c.source_ref.get("label") == "DMX TO B3A CANYON")
    ph = session.scalars(select(Placeholder).where(Placeholder.project_id == project_id)).all()
    kinds = {p.label: p.kind for p in ph}
    assert kinds["B3A Canyon"] == "fixture_run" and len(ph) == 15
    assert kinds["Fixtures"] == "fixtures" and kinds["120v Power"] == "power"
    assert canyon.candidates[0]["id"] == str(next(p.id for p in ph if p.label == "B3A Canyon"))
    assert canyon.level_id == levels["01"].id and canyon.to_label == "B3A Canyon"
    blob = session.get(Blob, s["blob"])
    assert blob is not None and blob.upload_state == "complete" and store.read(f"blobs/{s['blob']}")
    ops = session.scalars(
        select(Op).where(
            Op.project_id == project_id,
            Op.entity_kind.in_(("draft_device", "draft_cable", "placeholder")),
        )
    ).all()
    assert len(ops) == 93 + RUNS_001 + LINE_DRAFTS_001 + 15 == s["ops"] and all(
        o.state == "applied" and o.kind == "create" for o in ops
    )
    assert all(
        o.change_type == "Master edit" and o.reason == "Riser extraction: riser.pdf" for o in ops
    )
    json.dumps(ops[0].payload)
    again = _run(session, store, factory, project_id, FIXTURE.read_bytes(), client)
    assert again.job_state == "skipped" and again.stats["earlier_batch"] == str(batch.id)


@needs_fixture
def test_riser_job_with_claude_endpoints(session, store, factory):
    """The recorded Claude answers (TP-9): endpoints on every run, sheet 002 read by vision,
    low-confidence endpoints flagged, cost per run in the stats."""
    client = recorded_client()
    if not client.available():
        pytest.skip("no recorded Claude answers and no ANTHROPIC_API_KEY")
    project_id, levels = _project(session)
    batch = _run(session, store, factory, project_id, FIXTURE.read_bytes(), client)
    assert batch.job_state == "done", batch.stats
    s = batch.stats
    assert s["claude"]["calls"] == 11 + 15 and s["claude"]["model"] == client.model
    assert s["claude"]["input_tokens"] > 50_000 and s["claude"]["output_tokens"] > 5_000
    assert 0.5 < s["claude"]["cost_usd"] < 5.0
    assert all("error" not in b for b in s["claude_bands"]), s["claude_bands"]
    # sheet 002's bands got their levels and devices from the model
    assert set(s["levels"]) == set(SHEET_001_LEVELS) | SHEET_002_LEVELS
    sheet2 = s["sheets"][1]
    assert sheet2["devices"] >= 60 and sheet2["bubbles"] >= 20
    assert all(b["source"] == "model" for b in sheet2["bands"])
    rows = session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all()
    vision = [r for r in rows if r.extraction == "model"]
    assert len(vision) == sheet2["devices"] and all(
        r.confidence <= rx.MODEL_CONFIDENCE_CAP for r in vision
    )
    assert all(
        r.level_id is None and r.source_ref["sheet"] == "002" for r in vision
    )  # 14–28 are not project levels
    l16 = [r for r in vision if r.source_ref["level_code"] == "16"]
    assert {(r.model, r.qty) for r in l16} >= {
        ("ERP24-FT-241P", 1),
        ("UFMP8", 1),
        ("EBDK", 1),
        ("ERN4-RM-120", 1),
    }
    # the model classifies by role (T115); the draft's category is the role's
    roles_16 = {r.model: (r.role, r.category) for r in l16}
    assert roles_16["ERP24-FT-241P"] == ("relay_panel", "Power Distribution")
    assert roles_16["EBDK"] == ("ebdk", "Emergency Equipment")
    assert roles_16["ERN4-RM-120"] == ("equipment_rack", "Equipment Panels")
    assert all(r.role for r in rows)
    # lines with no bubble (T108, D192): the Tower's count, each asked about with a guess
    every = session.scalars(select(DraftCable).where(DraftCable.project_id == project_id)).all()
    unknown = [c for c in every if c.code is None]
    assert len(unknown) == s["cables_unknown_code"] == TOWER_UNKNOWN_CODE, len(unknown)
    assert all(
        "code:unknown" in c.conflicts and c.source_ref["kind"] == "riser_line" for c in unknown
    )
    # a load-circuit line is 120V to Fixtures on both sheets, the model-read 002 too (D221)
    loads = [c for c in unknown if rx.is_load_label(c.source_ref.get("label"))]
    assert {c.source_ref["sheet"] for c in loads} == {"001", "002"}, len(loads)
    for c in loads:
        code = [x for x in c.candidates if x["side"] == "code"]
        to = [x for x in c.candidates if x["side"] == "to"]
        assert [(x["value"], x.get("reason")) for x in code] == [("120V", "load")], c.source_ref
        assert [x["label"] for x in to] == ["Fixtures"], c.source_ref

    # every line leaves a device on its own band: none passes through, none is written backwards;
    # a feed's device is its To, its source placeholder its From (T204)
    def near(c):
        feed = any(
            x["side"] == "code" and rx.is_feed_code(x["value"]) and "reason" not in x
            for x in c.candidates or []
        ) and any(x["side"] == "from" and x["kind"] == "placeholder" for x in c.candidates or [])
        return "to" if feed else "from"

    assert all(
        any(x["side"] == near(c) and x["kind"] == "draft_device" for x in c.candidates or [])
        for c in unknown
    )
    assert (
        sheet2["unlabelled_lines"] >= 20
        and sum(1 for c in unknown if c.source_ref["sheet"] == "002") == sheet2["unlabelled_lines"]
    )
    guessed = [x for c in unknown for x in c.candidates or [] if x["side"] == "code"]
    assert len(guessed) >= len(unknown) * 2 // 3
    assert {x["value"] for x in guessed} <= set(rx.GUESS_CODES)
    assert all(x["confidence"] <= rx.MODEL_CONFIDENCE_CAP for x in guessed)
    assert {"0-10V", "120V"} <= {x["value"] for x in guessed}
    assert sum(s["code_guesses"].values()) == len(unknown)
    # cables: every run has endpoints now; the guesses are flagged
    cables = [c for c in every if c.code is not None]
    assert len(cables) >= RUNS_001 + 20
    unresolved = [c for c in cables if "endpoint:unresolved" in (c.conflicts or [])]
    assert len(unresolved) < len(cables) // 4, len(unresolved)
    low = [c for c in cables if c.confidence < rx.LOW_CONFIDENCE]
    assert low and all("endpoint:low_confidence" in c.conflicts for c in low)
    assert s["endpoints_low_confidence"] == sum(
        1 for c in every if c.confidence < rx.LOW_CONFIDENCE
    )  # lines with no bubble included
    resolved = [c for c in cables if c.from_label and (c.to_label or c.to_level_id)]
    assert len(resolved) >= len(cables) * 3 // 4
    assert all(
        c.confidence <= rx.MODEL_CONFIDENCE_CAP
        for c in cables
        if c.extraction == "model" and not c.source_ref.get("label")
    )
    # the traced runs (T107) keep their geometry whatever the model answered, and nothing the
    # model added on sheet 001 is the other end of a traced run
    traced = [c for c in cables if c.source_ref.get("traced")]
    assert len(traced) == s["endpoints_traced"] >= 41
    assert all(c.confidence == rx.TRACE_CONFIDENCE and c.extraction == "text" for c in traced)
    assert s["twins_folded"] == TWINS_001
    added = [
        c
        for c in cables
        if c.source_ref["sheet"] == "001" and str(c.source_ref.get("bubble", "")).startswith("new")
    ]
    assert len(added) <= 2, [(c.from_label, c.to_label) for c in added]
    # a DMX run from a Level 3 panel: from the panel, to a device or a level, with a candidate
    l03 = [c for c in cables if c.source_ref["level_code"] == "03" and c.code == "X"]
    assert l03 and any(c.from_label and c.from_label.startswith("CT03LCP") for c in l03)
    assert any(c["side"] == "from" and c["kind"] == "draft_device" for c in l03[0].candidates or [])
    # the recording is what the test ran against (nothing live in CI)
    if not client.recorder.record:
        assert s["claude"]["replayed"] == s["claude"]["calls"]
    client.recorder.save()


@needs_fixture
@needs_bom
@needs_master
@needs_ocr
def test_riser_after_the_master_and_the_bom(session, store, factory):
    """The Tower as it will be set up: the master seeded (D30), the BOM extracted, then the
    riser — the BOM's drafts carry both sources, the known conflicts are review items."""
    project_id, _ = import_file(session, store, factory, MASTER)
    bom_batch = bom.create_bom_batch(
        session,
        store,
        project_id=project_id,
        filename="BOM.pdf",
        data=BOM.read_bytes(),
        user=upsert_user(session, "Landry"),
    )
    assert runner.run_batch(factory, store, bom_batch.id, job=bom.import_bom) == "done"
    client = recorded_client()
    if not client.available():
        client = claude_api.Claude(api_key="", recorder=None)
    batch = _run(session, store, factory, project_id, FIXTURE.read_bytes(), client)
    assert batch.job_state == "done", batch.stats
    s = batch.stats
    assert s["merged_into_bom"] >= 15 and s["pooled_split"] >= 30 and s["bom_deleted"] >= 4
    levels = {
        lv.id: lv.level
        for lv in session.scalars(select(Level).where(Level.project_id == project_id))
    }
    drafts = session.scalars(
        select(DraftDevice).where(
            DraftDevice.project_id == project_id, DraftDevice.deleted_at.is_(None)
        )
    ).all()
    pi1004 = next(
        d
        for d in drafts
        if d.model == "PI1004"
        and levels.get(d.level_id) == "01"
        and d.source_ref["kind"] == "bom_line"
    )
    assert "qty:bom≠riser" in d.conflicts if (d := pi1004) else False
    assert pi1004.source_ref["riser"]["qty"] == 2 and pi1004.qty == 1
    items = session.scalars(
        select(ReviewItem).where(
            ReviewItem.project_id == project_id, ReviewItem.kind == "source_conflict"
        )
    ).all()
    sensors = next(
        i for i in items if i.subject["level_code"] == "03" and i.subject["model"] == "P-DOC-C-LR"
    )
    assert {c["side"]: c["value"] for c in sensors.candidates} == {
        "riser": 13,
        "bom": 13,
        "master": 9,
    }
    assert sensors.level_id is not None and sensors.state == "open"
    deleted = session.scalars(
        select(DraftDevice).where(
            DraftDevice.project_id == project_id, DraftDevice.deleted_at.is_not(None)
        )
    ).all()
    assert {d.model for d in deleted} >= {"ERP24-FT-241P", "EBDK", "UFMP8"}
    assert all("Placed by the riser" in d.delete_reason for d in deleted)
    assert s["source_conflicts"] == len(items) <= 6


def test_bad_uploads_are_refused(session, store):
    project_id, _ = _project(session)
    with pytest.raises(runner.ImportError_, match="not a PDF"):
        riser.create_riser_batch(
            session, store, project_id=project_id, filename="x.pdf", data=b"hello", user=None
        )
    with pytest.raises(runner.ImportError_, match="unknown project"):
        riser.create_riser_batch(
            session, store, project_id=uuid7(), filename="x.pdf", data=b"%PDF", user=None
        )


@needs_fixture
def test_imports_route_queues_a_riser_batch(client, session, store):
    project_id, _ = _project(session)
    r = client.post(
        "/imports",
        headers={**HDR, "X-Survey-User": "Landry"},
        data={"project_id": str(project_id), "kind": "riser"},
        files={"file": ("riser.pdf", FIXTURE.read_bytes(), "application/pdf")},
    )
    assert r.status_code == 202, r.text
    body = r.json()
    assert (
        body["kind"] == "riser" and body["job_state"] == "queued" and body["files"][0]["pages"] == 2
    )
    assert client.get(f"/imports/{body['id']}", headers=HDR).json()["kind"] == "riser"


def test_claude_cost_and_recording(tmp_path):
    assert claude_api.cost_of("claude-opus-5-5", 1_000_000, 100_000) == 6.0
    assert claude_api.cost_of("claude-fable-5-1", 100_000, 10_000) == 1.5
    assert claude_api.cost_of("something-else", 1, 1) is None
    rec = claude_api.Recorder(tmp_path / "rec.json", record=False)
    c = claude_api.Claude(api_key="", recorder=rec)
    assert c.available()  # a recording is a source of answers
    key = claude_api.request_key(c.model, "s", "p", {"type": "object"}, [b"img"])
    rec.put(
        key,
        {
            "label": "x",
            "model": c.model,
            "input_tokens": 1000,
            "output_tokens": 100,
            "data": {"ok": True},
        },
    )
    a = c.extract(system="s", prompt="p", schema={"type": "object"}, images=[b"img"], label="x")
    assert (
        a.data == {"ok": True}
        and a.replayed
        and a.cost_usd == claude_api.cost_of(c.model, 1000, 100)
    )
    assert c.totals()["calls"] == 1 and c.totals()["replayed"] == 1
    with pytest.raises(claude_api.ClaudeError, match="no recorded answer"):
        c.extract(system="s", prompt="other", schema={"type": "object"}, images=[], label="y")
    rec.save()
    assert json.loads((tmp_path / "rec.json").read_text())[key]["data"] == {"ok": True}


TOWER_UNKNOWN_CODE = 220  # 221 lines, B2's l96 folded into B1's Unison landing (T211)
"""Lines with no bubble on the Tower's riser, both sheets, with the recorded answers (T108)."""


def test_a_symbol_label_that_ends_its_row_at_the_keyword():
    """A row `<model> PARADIGM` (or `… UNISON`) that ends at the keyword has no word after it:
    the model before it is the device (an IndexError on a riser of 2026-12-01)."""
    b = rx.Band(page=1, column=0, index=0, top=0.0, bottom=100.0, x0=0.0, x1=500.0)
    words = [
        rx.Tok("P-TS7-E", 100.0, 40.0, 140.0, 48.0, 8.0),
        rx.Tok("PARADIGM", 143.0, 40.0, 190.0, 48.0, 8.0),
    ]
    devices = rx.devices_of(b, words)
    assert [d.model_raw for d in devices] == ["P-TS7-E"]


# ---------------------------------------------- the grid layout (T220, D317)

IAH = SERVER_DIR.parent / "fixtures" / "IAH_riser.pdf"
IAH_LEVELS = ("B", "01", "02", "03", "04", "05", "06")
IAH_ALIAS = {
    "Ticketing": "01",
    "Concourse": "02",
    "Checkpoint": "03",
    "Parking L4": "04",
    "Parking L5": "05",
}
"""D317 (1), as a person types them in Vocabulary → Level aliases (B and 06: not on the riser)."""

IAH_ROWS = ["PARKING L5", "PARKING L4", "CHECKPOINT", "CONCOURSE", "TICKETING"]
IAH_AREAS = {
    # sheet → row → the areas its labelled cells name, left to right
    "001": [
        [45, 46, 54, 55, 56],
        [44, 45, 46, 53, 54, 55, 56],
        [43, 44, 45, 46, 54, 55],
        [44, 45, 46, 54, 55, 56],
        [43, 44, 45, 46, 53, 54, 55, 56],
    ],
    "002": [[65, 66], [64, 65, 66], [63, 64, 65, 66], [63, 64, 65, 66], [57, 58, 63, 64, 65, 66]],
}

IAH_TABLE = {
    # level → model → count, both sheets; `P-NSPS-D*` is the kit (`P-NSPS-DIN W/ENCLOSURE`),
    # `P-NSPS-D` the loose one in a DIN28 / DIN14 enclosure. Checked by eye on the sheets: three
    # cells whole (TICKETING 44 and 55, CONCOURSE 65), the rack, eleven of the relay panels and
    # every room; in the rest every `QTY:` has one symbol it can belong to and none is left over.
    None: {"DEBC-6": 11, "EBDK": 2},  # `LOCATION TBD` (D317 (3))
    "01": {
        "EBDK": 2, "ERP24-FT-241P": 2, "ERP48-FT-481P": 6, "M-TS8": 1, "P-DOC-C-LR": 17,
        "P-DOC-C-SR": 48, "P-DOC-SM2": 3, "P-LS": 13, "P-NSPS-D": 4, "PI1002": 22, "PI1004": 1,
        "UFMP4": 8, "UFMP8": 13,
    },
    "02": {
        "35U RACK": 1, "DIN8": 3, "EBDK": 2, "ERP24-FT-241P": 4, "ERP48-FT-481P": 4, "M-TS8": 1,
        "P-DOC-C-LR": 13, "P-DOC-C-SR": 60, "P-NSPS-D*": 4, "P-TS18": 1, "PI1002": 49,
        "SNB16F": 4, "UFMP4": 4, "UFMP8": 11,
    },
    "03": {
        "EBDK": 2, "ERP24-FT-121P": 1, "ERP24-FT-241P": 1, "ERP48-FT-481P": 5, "P-DOC-C-LR": 23,
        "P-DOC-C-SR": 55, "P-DOC-SM2": 4, "P-NSPS-D": 2, "P-NSPS-D*": 2, "P-TS7-E": 1,
        "PI1002": 20, "UFMP4": 3, "UFMP8": 8,
    },
    "04": {
        "DIN8": 2, "ERP24-FT-121P": 4, "P-DOC-C-LR": 5, "P-DOC-C-SR": 6, "P-LS": 1,
        "P-NSPS-D*": 4, "PI1002": 17, "UFMP4": 2, "UFMP8": 2,
    },
    "05": {
        "DIN8": 2, "EBDK": 2, "ERP48-FT-481P": 2, "P-DOC-C-LR": 4, "P-LS": 2, "PI1002": 4,
        "UFMP4": 2,
    },
}  # fmt: skip

IAH_ORDER_DIFFERS = {"P-DOC-C-SR": (169, 165), "P-DOC-C-LR": (62, 65), "PI1002": (112, 110)}
"""Model → (the riser's count, the order's): the only models on which the two sources differ.
The drawing's own, not a misreading: 231 ceiling sensors drawn against 230 ordered (four more
small-range, three fewer large-range) and two more stations. T222 flags them; nothing here hides
them."""

IAH_PANELS = [
    # level, tag, ERP-FT-…, room, option cards (LVD, RTO, VB)
    ("05", "HN5A-RP1", "481P", "UPS ROOM B.P700.06", (2, 1, 2)),
    ("05", "HN5B-RP1", "481P", "UPS ROOM B.P700.08", (2, 1, 2)),
    ("04", "H4NB2-RP1", "121P", "ELEC. RM B.P500.01", (1, 0, 0)),
    ("04", "H4NB1-RP1", "121P", "ELEC. RM B.P500.08", (1, 0, 0)),
    ("03", "H3NA-RP1", "481P", "ELEC. RM B.P300.05", (2, 0, 0)),
    ("03", "H3NA-RP2", "481P", "ELEC. RM B.P300.05", (2, 1, 2)),
    ("03", "H3NB-RP1", "481P", "ELEC. RM B.P300.12", (2, 0, 0)),
    ("02", "H2NA-RP1", "481P", "ELEC. RM B.P250.40", (2, 0, 0)),
    ("02", "H2NA-RP2", "241P", "ELEC. RM B.P250.40", (1, 1, 1)),
    ("02", "H2NB1-RP1", "481P", "ELEC. RM B.P200.39", (2, 0, 0)),
    ("02", "H2NB2-RP1", "241P", "ELEC. RM B.P200.01", (1, 0, 0)),
    ("01", "H1NA-RP1", "481P", "ELEC. RM B.P150.37", (2, 0, 0)),
    ("01", "H1NA-RP2", "481P", "ELEC. RM B.P150.37", (2, 1, 2)),
    ("01", "H1NB2", "241P", "ELEC. RM B.P100.31", (1, 0, 0)),
    ("04", "H4SB2-RP1", "121P", "ELEC. RM B.P500.31", (1, 0, 0)),
    ("04", "H4SB1-RP1", "121P", "ELEC. RM B.P500.24", (1, 0, 0)),
    ("03", "H3SA-RP2", "481P", "ELEC. RM B.P300.61", (2, 1, 1)),
    ("03", "H3SA-RP1", "241P", "ELEC. RM B.P300.30", (1, 0, 0)),
    ("03", "H3SA-RP3", "121P", "ELEC. RM B.P300.61", (1, 0, 0)),
    ("03", "H3SB-RP1", "481P", "ELEC. RM B.P300.61", (2, 0, 0)),
    ("02", "H2SA-RP1", "481P", "ELEC. RM B.P250.28", (2, 0, 0)),
    ("02", "H2SA-RP2", "241P", "ELEC. RM B.P250.28", (1, 1, 1)),
    ("02", "H2SB1-RP1", "481P", "ELEC. RM B.P200.07", (2, 0, 0)),
    ("02", "H2SB2-RP1", "241P", "ELEC. RM B.P200.04", (1, 0, 0)),
    ("01", "H1SA-RP1", "481P", "ELEC. RM B.P150.36", (2, 0, 0)),
    ("01", "H1SA-RP2", "481P", "ELEC. RM B.P150.36", (2, 0, 0)),
    ("01", "H1SA-RP3", "481P", "ELEC. RM B.P150.36", (2, 0, 0)),
    ("01", "H1SA-RP4", "481P", "ELEC. RM B.P150.36", (2, 1, 2)),
    ("01", "H1SB2-RP", "241P", "ELEC. RM B.P100.09", (1, 0, 0)),
]

IAH_FOUNDRY = [
    # level, the fixture tag above the symbol, model, QTY
    ("05", "E1", "UFMP4", 1),
    ("05", "E2", "UFMP4", 1),
    ("04", "D1", "UFMP8", 1),
    ("04", "D2", "UFMP4", 1),
    ("03", "C1", "UFMP8", 1),
    ("03", "C2", "UFMP4", 1),
    ("03", "C3-C4", "UFMP8", 2),
    ("03", "C5-C7", "UFMP8", 3),
    ("02", "B1", "UFMP4", 1),
    ("02", "B2", "UFMP4", 1),
    ("02", "B3", "UFMP8", 1),
    ("02", "B4", "UFMP8", 1),
    ("02", "B5-B6,B8", "UFMP8", 3),
    ("02", "B7", "UFMP4", 1),
    ("02", "B9-B13", "UFMP8", 5),
    ("01", "A1", "UFMP8", 1),
    ("01", "A2", "UFMP8", 1),
    ("01", "A3", "UFMP4", 1),
    ("01", "A4-A11", "UFMP8", 8),
    ("01", "A4.5,A9.5,A12", "UFMP4", 3),
    ("01", "A13", "UFMP8", 1),
    ("01", "A14", "UFMP4", 1),
    ("04", "D3", "UFMP4", 1),
    ("04", "D4", "UFMP8", 1),
    ("03", "C8-C9", "UFMP8", 2),
    ("03", "C10", "UFMP4", 1),
    ("03", "C11", "UFMP4", 1),
    ("02", "B14", "UFMP4", 1),
    ("02", "B15", "UFMP8", 1),
    ("01", "A15", "UFMP8", 1),
    ("01", "A16", "UFMP8", 1),
    ("01", "B14,A17,A17.5", "UFMP4", 2),
    ("01", "A18", "UFMP4", 1),
]

IAH_RACK = [
    ("P-CCS", 1),
    ("ERn4-RM", 2),
    ("P-ACP", 4),
    ("ERn-BM", 4),
    ("24-PORT PATCH PANEL", 2),
    ("BRUSH PANEL 1U", 2),
    ("C1300-28P", 2),
    ("MSCX-50-VCC", 1),
    ("RSN 8-PORT TERM GATEWAY (DUAL)", 3),
    ("UNINTERRUPTIBLE POWER SUPPLY", 1),
]


def iah_norm(alias: dict[str, str] | None = None) -> bx.Target:
    levels = {c: uuid7() for c in IAH_LEVELS}
    return bx.Target(levels=levels, level_alias=IAH_ALIAS if alias is None else alias)


def iah_target(alias: dict[str, str] | None = None, **kw) -> rx.Target:
    norm = iah_norm(alias)
    return rx.Target(levels=norm.levels, bom_target=norm, file="IAH_riser.pdf", **kw)


@pytest.fixture(scope="module")
def iah() -> rx.Riser:
    if not IAH.exists():
        pytest.skip(f"golden fixture missing: {IAH} (CLAUDE.md §6)")
    return rx.analyse(IAH.read_bytes())


def _kind(d: rx.Device) -> str:
    return d.model + ("*" if d.ref.get("enclosure") == "W/ENCLOSURE" else "")


def test_iah_cells_and_their_levels(iah):
    """Both sheets are grids: five rows each, every labelled cell found (32 + 19) — the label
    wrapped onto two rows in a narrow cell, the two that share a row — and each cell's level is
    its name through the project's level aliases, the row's where the label does not say."""
    s1, s2 = iah.sheets
    assert (s1.drawing, s1.has_text, s2.drawing, s2.has_text) == ("001", True, "002", True)
    assert s1.grid is not None and s2.grid is not None
    rows = {s.drawing: [(round(a), round(b)) for a, b in s.grid.rows] for s in iah.sheets}
    assert rows["001"] == [(328, 613), (613, 861), (861, 1155), (1155, 1423), (1423, 1731)]
    # sheet 2 draws no rule under its last row: the column rules' end closes it
    assert rows["002"] == [(227, 525), (525, 783), (783, 1090), (1090, 1370), (1370, 1692)]
    assert not s1.grid.notes and not s2.grid.notes  # no label outside a cell, no QTY left over

    # no alias: nothing has a level, and the names a person must add are listed (`PARKING`
    # alone waits for its row: `PARKING L4` is the name that needs the alias)
    assert rg.name_levels(iah, iah_norm({})) == sorted(IAH_ROWS)
    assert iah.levels() == [] and iah.stats()["unmatched_levels"] == sorted(IAH_ROWS)

    assert rg.name_levels(iah, iah_norm()) == []
    for s in iah.sheets:
        cells = [b for b in s.bands if b.kind == "cell"]
        assert all(b.label and b.level_code for b in cells)
        for ri, areas in enumerate(IAH_AREAS[s.drawing]):
            row = sorted((b for b in cells if b.index == ri), key=lambda b: b.x0)
            assert [int(b.label.rsplit(" ", 1)[1]) for b in row] == areas, (s.drawing, ri)
            assert {b.level_code for b in row} == {IAH_ALIAS[IAH_ROWS[ri].title()]}
            assert all(a.x1 <= b.x0 + 0.01 for a, b in zip(row, row[1:], strict=False))
    assert sum(1 for b in s1.bands if b.kind == "cell") == 32
    assert sum(1 for b in s2.bands if b.kind == "cell") == 19
    by_label = {b.label: b for b in iah.bands if b.label}
    # the wrapped labels (`TICKETING LVL -` / `AREA 53`) and the pair on one row
    assert by_label["TICKETING LVL - AREA 53"].key == "p1r4c4"
    assert by_label["PARKING L4 LVL - AREA 53"].level_code == "04"
    assert by_label["TICKETING LVL - AREA 57"].x1 == by_label["TICKETING LVL - AREA 58"].x0
    # a label that does not say its level takes the row's; every other one reads its alias
    odd = by_label["PARKING LVL - AREA 66"]
    assert (odd.level_code, odd.level_source, odd.level_name) == ("04", "row", "PARKING")
    assert {b.level_source for b in by_label.values() if b is not odd} == {"alias"}
    # the rack's cell has no column rule at x 538 in its row: AREA 44 runs out to the rule's end
    assert round(by_label["CONCOURSE LVL - AREA 44"].x0) == 85
    # what stands left of the grid is the sheet's margin, with no level
    margin = next(b for b in s1.bands if b.kind == "margin")
    assert (margin.key, margin.level_code, margin.label) == ("p1m", None, None)
    assert all(b.kind == "cell" for b in s2.bands)
    stats = iah.stats()["sheets"][0]
    assert (stats["layout"], stats["rows"], stats["bands"][0]["cell"]) == (
        "grid",
        5,
        "PARKING L5 LVL - AREA 45",
    )
    # only some names known: the rest stay without a level and are reported
    assert rg.name_levels(iah, iah_norm({"TICKETING LVL": "01"})) == sorted(IAH_ROWS[:4])
    assert set(iah.levels()) == {"01"}
    rg.name_levels(iah, iah_norm())


def test_iah_devices_by_level_and_model(iah):
    """Every symbol of both sheets from the text layer: the counts per level and model against
    the table checked by eye, and against the order's totals — where the two differ the test
    names the difference."""
    rg.name_levels(iah, iah_norm())
    table: dict[str | None, Counter] = {}
    for s in iah.sheets:
        for d in s.devices:
            level = None if d.location else d.band.level_code
            table.setdefault(level, Counter())[_kind(d)] += d.qty
    assert {k: dict(sorted(v.items())) for k, v in table.items()} == IAH_TABLE
    assert (len(iah.sheets[0].devices), len(iah.sheets[1].devices)) == (128, 80)
    devices = [d for s in iah.sheets for d in s.devices]
    assert all(d.extraction == "text" and d.confidence == rx.TEXT_CONFIDENCE for d in devices)

    # against the order (the Material List's drafts, T219): equal on every model but three
    order: Counter = Counter()
    for _, model, _, qty in IAH_DRAFTS:
        order[model] += qty
    drawn: Counter = Counter()
    for by_model in IAH_TABLE.values():
        for kind, qty in by_model.items():
            drawn[kind.rstrip("*")] += qty
    enclosure_alone = drawn.pop("DIN8")  # on the order a DIN8 is the loose NSPS's accessory
    assert set(drawn) == set(order)
    assert {m: (drawn[m], order[m]) for m in order if drawn[m] != order[m]} == IAH_ORDER_DIFFERS

    # the NSPS: 10 kits (`… W/ENCLOSURE`), 6 loose in a DIN28 (4) or DIN14 (2) with what the
    # enclosure lists; a DIN8 holding a gateway alone is the enclosure itself (D318 (1))
    nsps = [d for d in devices if d.role == "nsps"]
    kits = [d for d in nsps if d.ref.get("enclosure") == "W/ENCLOSURE"]
    loose = [d for d in nsps if d not in kits]
    assert (len(kits), len(loose)) == (10, 6)
    assert all(d.model_raw == "P-NSPS-DIN" and d.qty == 1 and not d.accessories for d in kits)
    assert Counter(d.ref["enclosure"] for d in loose) == {
        "DIN28-H WALL-MOUNTED": 4,
        "DIN14-H WALL-MOUNTED": 2,
    }
    din28 = next(d for d in loose if d.ref["enclosure"].startswith("DIN28"))
    assert [(a["model"], a["qty"], a["role"]) for a in din28.accessories] == [
        ("DIN28", 1, "accessory"),
        ("RSN-DMX4-DIN", 1, "accessory"),
        ("RSN-OPTO-8DIN", 1, "accessory"),
        ("PS-DIN48", 1, "accessory"),
    ]
    din8 = [d for d in devices if d.model == "DIN8"]
    assert len(din8) == enclosure_alone == 7 and all(
        (d.role, d.category, d.ref["enclosure"]) == ("other", "Equipment", "DIN8 WALL-MOUNTED")
        and [(a["model"], a["qty"]) for a in d.accessories] == [("RSN-DMX4-DIN", 1)]
        for d in din8
    )
    parts: Counter = Counter()
    for d in [*nsps, *din8]:
        for a in d.accessories:
            parts[a["model"]] += a["qty"]
    # the order's DIN parts (T219): DIN28 4, DIN14 2, DIN8 7, gateways 13, PS-DIN48 4, OPTO 4
    assert parts == {
        "DIN28": 4,
        "DIN14": 2,
        "RSN-DMX4-DIN": 13,
        "PS-DIN48": 4,
        "RSN-OPTO-8DIN": 4,
    }

    # the rack is named from its label, with every item printed in it
    rack = next(d for d in devices if d.role == "equipment_rack")
    assert (rack.name, rack.model, rack.room, rack.label) == (
        "Equipment Rack 35U",
        "35U RACK",
        "B.P250.40",
        "EQUIPMENT RACK - 35U",
    )
    assert [(a["model"], a["qty"]) for a in rack.accessories] == IAH_RACK
    assert all(a["role"] == "component" for a in rack.accessories)
    assert rack.band.label == "CONCOURSE LVL - AREA 44"

    # Foundry panels: the fixture tag above each, and its QTY
    foundry = [
        (d.band.level_code, d.ref.get("tag"), d.model, d.qty)
        for d in devices
        if d.role == "foundry_panel"
    ]
    assert foundry == IAH_FOUNDRY
    assert all(d.name is None for d in devices if d.role == "foundry_panel")

    # `LOCATION TBD`: the two DEBC-6 left of the grid and the two EBDK on its edge
    tbd = [(d.model, d.qty, d.band.kind) for d in devices if d.location == "LOCATION TBD"]
    assert sorted(tbd) == [
        ("DEBC-6", 5, "margin"),
        ("DEBC-6", 6, "margin"),
        ("EBDK", 1, "cell"),
        ("EBDK", 1, "cell"),
    ]
    assert all(
        (d.role, d.category) == ("other", "Equipment") for d in devices if d.model == "DEBC-6"
    )

    # the touchscreens by the order's models, each with the room printed under it
    screens = {
        d.model_raw: (d.model, d.band.level_code, d.room)
        for d in devices
        if d.role == "touchscreen" and d.model != "M-TS8"
    }
    assert screens == {
        "P-TS18-V2": ("P-TS18", "02", "B.P250.40"),
        "P-TS7-E": ("P-TS7-E", "03", "ELEC. RM B.P300.61"),
    }
    assert sorted(d.room for d in devices if d.model == "M-TS8") == ["B.P150.21", "B.P250.40"]
    snb = [d for d in devices if d.model == "SNB16F"]
    assert len(snb) == 4 and all(
        (d.role, d.category, d.band.level_code) == ("other", "Equipment", "02")
        and [a["model"] for a in d.accessories] == ["MM FIBER KIT"]
        for d in snb
    )
    # every station and sensor carries its own callout; only the screens print none
    counted = [d for d in devices if d.role in ("station", "sensor", "foundry_panel")]
    assert all(d.qty_source == "qty" for d in counted)
    # an EBDK's room is its own, never the panel's beside it
    ebdk_rooms = Counter(d.room for d in devices if d.role == "ebdk")
    assert ebdk_rooms == {
        None: 5,
        "ELEC. RM B.P300.05": 1,
        "ELEC. RM B.P250.40": 1,
        "ELEC. RM B.P150.37": 1,
        "ELEC. RM B.P250.28": 1,
        "ELEC. RM B.P150.36": 1,
    }


def test_iah_relay_panels_by_name_and_room(iah):
    """The 29 relay panels by the label above `ECHO ERP-FT-nnnP`, whatever its form (`H1NB2`,
    `H1SB2-RP`), with their room and option cards: 5 × 121P, 7 × 241P, 17 × 481P and the cards'
    totals are the order's."""
    rg.name_levels(iah, iah_norm())
    panels = [d for s in iah.sheets for d in s.devices if d.role == "relay_panel"]
    read = []
    for d in panels:
        cards = {a["model"]: a["qty"] for a in d.accessories}
        assert set(cards) <= {"ERP-FT-LVD", "ERP-RTO", "ERP-FT-VB"}
        read.append(
            (
                d.band.level_code,
                d.name,
                d.model_raw.removeprefix("ERP-FT-"),
                d.room,
                (cards.get("ERP-FT-LVD", 0), cards.get("ERP-RTO", 0), cards.get("ERP-FT-VB", 0)),
            )
        )
    assert read == IAH_PANELS
    assert Counter(d.model for d in panels) == {
        "ERP24-FT-121P": 5,
        "ERP24-FT-241P": 7,
        "ERP48-FT-481P": 17,
    }
    assert all(d.label == d.name and d.qty == 1 for d in panels)
    # the order's option cards: 46 ERP-FT-LVD, 8 ERP-RTO, 13 ERP-FT-VB
    assert tuple(sum(p[4][i] for p in IAH_PANELS) for i in range(3)) == (46, 8, 13)


def test_iah_drafts(iah):
    """`build` on the grid: one draft per symbol on its cell's level, none on a level the project
    lacks; the `LOCATION TBD` devices with no level; the cell, room and tag in `source_ref`; no
    EBDK / relay-panel pairing finding (a cell is one area of a level, not the level)."""
    t = iah_target()
    res = rx.build(iah, t)
    by_id = {v: k for k, v in t.levels.items()}
    assert len(res.drafts) == 208 and res.merged == 0 and not res.edits and not res.deletions
    assert all(d.level_id is None or d.level_id in by_id for d in res.drafts)
    table: dict[str | None, Counter] = {}
    for d in res.drafts:
        kind = d.model + ("*" if d.source_ref.get("enclosure") == "W/ENCLOSURE" else "")
        table.setdefault(by_id.get(d.level_id), Counter())[kind] += d.qty
    assert {k: dict(sorted(v.items())) for k, v in table.items()} == IAH_TABLE
    assert {"B", "06"}.isdisjoint(d.level_code for d in res.drafts)  # not on the riser
    none = [d for d in res.drafts if d.level_id is None]
    assert sorted((d.model, d.qty) for d in none) == [
        ("DEBC-6", 5),
        ("DEBC-6", 6),
        ("EBDK", 1),
        ("EBDK", 1),
    ]
    assert all(
        d.level_basis == "riser_location_tbd"
        and d.source_ref["location"] == "LOCATION TBD"
        and d.row()["source_ref"]["level_code"] is None
        for d in none
    )
    assert all(d.level_basis == "riser_band" for d in res.drafts if d.level_id is not None)
    # the area is the cell's label in `source_ref`, nowhere else (D317 (2))
    panel = next(d for d in res.drafts if d.name == "H2NB1-RP1")
    assert panel.source_ref["cell"] == "CONCOURSE LVL - AREA 45"
    assert panel.source_ref["room"] == "ELEC. RM B.P200.39"
    assert (panel.source_ref["band"], panel.source_ref["sheet"]) == ("p1r3c1", "001")
    assert (panel.role, panel.category, panel.model, panel.model_raw) == (
        "relay_panel",
        "Power Distribution",
        "ERP48-FT-481P",
        "ERP-FT-481P",
    )
    assert [(a["model"], a["qty"]) for a in panel.accessories] == [("ERP-FT-LVD", 2)]
    assert all("cell" in d.source_ref for d in res.drafts if d.source_ref["band"] != "p1m")
    tagged = next(d for d in res.drafts if d.source_ref.get("tag") == "A4-A11")
    assert (tagged.model, tagged.qty, tagged.name) == ("UFMP8", 8, None)
    rack = next(d for d in res.drafts if d.role == "equipment_rack")
    assert (rack.name, rack.model, rack.category) == (
        "Equipment Rack 35U",
        "35U RACK",
        "Equipment Panels",
    )
    # only the SR / LR question is flagged; no pairing or network finding on a cell
    assert {c for d in res.drafts for c in d.conflicts} == {"model:SR/LR"}
    assert not res.findings and not res.conflicts
    # the library's type, when there is one, names the role and category (T115)
    norm = iah_norm()
    norm.library = [bx.LibraryModel("DIN8", "Equipment Rack", role="equipment_rack")]
    res2 = rx.build(iah, rx.Target(levels=norm.levels, bom_target=norm, file="IAH_riser.pdf"))
    assert {(d.role, d.category) for d in res2.drafts if d.model == "DIN8"} == {
        ("equipment_rack", "Equipment Rack")
    }


class _NoCalls:
    """A Claude client with a key that must never be asked."""

    calls = 0

    def available(self) -> bool:
        return True

    def extract(self, **_kw):
        self.calls += 1
        raise AssertionError("no Claude call is expected")

    def totals(self) -> dict:
        return {"calls": self.calls}


def test_a_grid_with_no_alias_stops_before_any_claude_call(session, store, factory):
    """A project with no level alias for the riser's names: the job ends `failed` before any
    Claude call, with the names in `stats.unmatched_levels` and in the message; once the aliases
    exist the same file runs (a failed batch is not `already extracted`) and every draft has its
    level. A grid's cells make no call with the band prompt (their own is T221's)."""
    if not IAH.exists():
        pytest.skip(f"golden fixture missing: {IAH} (CLAUDE.md §6)")
    project_id, levels = _project(session, IAH_LEVELS)
    client = _NoCalls()
    data = IAH.read_bytes()
    batch = _run(session, store, factory, project_id, data, client, name="IAH_riser.pdf")
    assert batch.job_state == "failed", batch.stats
    s = batch.stats
    assert s["unmatched_levels"] == sorted(IAH_ROWS)
    assert "CHECKPOINT, CONCOURSE, PARKING L4, PARKING L5, TICKETING" in s["error"]
    assert "Level aliases" in s["error"]
    assert [sh["layout"] for sh in s["sheets"]] == ["grid", "grid"]
    assert all(b["level"] is None for sh in s["sheets"] for b in sh["bands"])
    assert client.calls == 0
    assert not session.scalars(
        select(DraftDevice).where(DraftDevice.project_id == project_id)
    ).all()

    for name, code in IAH_ALIAS.items():
        canonical = Vocab(id=uuid7(), project_id=project_id, list="level_alias", value=code)
        variant = Vocab(
            id=uuid7(),
            project_id=project_id,
            list="level_alias",
            value=name,
            canonical_of_id=canonical.id,
        )
        session.add_all([canonical, variant])
    session.commit()
    batch = _run(session, store, factory, project_id, data, client, name="IAH_riser.pdf")
    assert batch.job_state == "done", batch.stats
    s = batch.stats
    assert s["unmatched_levels"] == [] and set(s["levels"]) == {"01", "02", "03", "04", "05"}
    assert client.calls == 0 and s["claude_bands"] == []
    assert s["device_drafts"] == 208
    assert s["drafts_by_level"] == {"(none)": 4, "01": 60, "02": 54, "03": 45, "04": 30, "05": 15}
    rows = session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all()
    ids = {lv.id: code for code, lv in levels.items()}
    assert len(rows) == 208 and all(r.level_id is None or r.level_id in ids for r in rows)
    assert Counter(ids.get(r.level_id) for r in rows) == {
        None: 4,
        "01": 60,
        "02": 54,
        "03": 45,
        "04": 30,
        "05": 15,
    }
    tbd = [r for r in rows if r.level_id is None]
    assert {r.model for r in tbd} == {"DEBC-6", "EBDK"} and all(
        r.level_basis == "riser_location_tbd" and r.source_ref["level_code"] is None for r in tbd
    )
    panel = next(r for r in rows if r.name == "HN5A-RP1")
    assert panel.level_id == levels["05"].id
    assert panel.source_ref["room"] == "UPS ROOM B.P700.06"
    assert panel.source_ref["cell"] == "PARKING L5 LVL - AREA 56"


# a small grid, drawn by hand: what the layout rules do without the fixture


def _dashes(pos: float, lo: float, hi: float, across: bool) -> list:
    """A dashed rule: 7.4 pt dashes 3.7 pt apart, along y = `pos` (`across`) or x = `pos`."""
    out, a = [], lo
    while a < hi - 0.01:
        b = min(a + 7.4, hi)
        out.append(((a, pos), (b, pos)) if across else ((pos, a), (pos, b)))
        a = b + 3.7
    return out


def _words(text: str, x: float, y: float, size: float) -> list[rx.Tok]:
    out = []
    for word in text.split():
        w = len(word) * size * 0.5
        out.append(rx.Tok(word, x, y, x + w, y + size, size))
        x += w + size * 0.3
    return out


def _small_grid() -> tuple[list, list[rx.Tok]]:
    """Two rows (y 100–400, 400–700; no rule under the second), column rules at x 300 / 600 /
    900 through both and at 370 through the second only; the row rules run out to x 100 on the
    left with no column rule there."""
    segs = (
        _dashes(100, 300, 900, True)
        + _dashes(400, 100, 900, True)
        + [seg for x in (300, 600, 900) for seg in _dashes(x, 100, 700, False)]
        + _dashes(370, 400, 700, False)
        + [((50.0, 250.0), (950.0, 250.0)), ((700.0, 0.0), (700.0, 800.0))]  # wires, solid
    )
    words = (
        _words("NORTH L2 LVL - AREA 1", 110, 380, 8)
        + _words("NORTH LVL - AREA 3", 610, 380, 8)
        + _words("SOUTH LVL -", 110, 660, 8)
        + _words("AREA 4", 110, 670, 8)
        + _words("SOUTH LVL - AREA 5 SOUTH LVL - AREA 6", 304, 680, 8)
        + _words("EAST LVL - AREA 7", 610, 680, 8)
        # the same words at reference size are no cell label
        + _words("TO P-NSPS-DIN SOUTH LVL - AREA 6", 320, 500, 6)
        # the cell with no label: a relay panel with its tag, cards and room, a station
        + _words("LP-7", 414, 150, 3.6)
        + _words("ECHO ERP-FT-241P", 400, 154, 3.6)
        + _words("24 x 20 SINGLE", 404, 160, 3)
        + _words("POLE RELAYS", 407, 163.5, 3)
        + _words("1 - ERP-FT LVD", 405, 167, 3)
        + _words("1 - ERP-FT-RTO", 405, 170.5, 3)
        + _words("ELEC. RM 2.104", 404, 230, 3)
        + _words("PARADIGM PI1002", 500, 300, 3)
        + _words("QTY: 03", 506, 330, 3)
        + _words("QTY: 09", 560, 120, 3)  # under no symbol
        # on the grid's left edge and outside it
        + _words("EBDK", 60, 500, 3)
        + _words("LOCATION TBD", 40, 540, 3)
    )
    return segs, words


def test_grid_layout_rules():
    """The grid without the fixture: rows between the row rules and down to the column rules'
    end, a row's cells between the column rules that span it, labels wrapped and paired, levels
    by alias and by row, what stands outside in the margin, callouts on their symbols."""
    segs, words = _small_grid()
    hs, vs = rg.dashed_rules(segs)
    assert [(round(r.pos), round(r.lo)) for r in hs] == [(100, 300), (400, 100)]
    assert all(890 < r.hi <= 900 for r in hs)  # the solid wires are no rule
    assert sorted(round(r.pos) for r in vs) == [300, 370, 600, 900]
    grid = rg.grid_of(1, words, segs, 1000.0, None)
    # no rule under the second row: the column rules' end (their last whole dash) closes it
    assert grid is not None and [(round(a), round(b)) for a, b in grid.rows] == [
        (100, 400),
        (400, 696),
    ]
    cells = {c.key: (round(c.x0), round(c.x1), c.label) for c in grid.cells}
    assert cells == {
        "p1r0c0": (100, 300, "NORTH L2 LVL - AREA 1"),
        "p1r0c1": (300, 600, None),
        "p1r0c2": (600, 900, "NORTH LVL - AREA 3"),
        "p1r1c0": (100, 300, "SOUTH LVL - AREA 4"),
        "p1r1c1": (300, 370, "SOUTH LVL - AREA 5"),
        "p1r1c2": (370, 600, "SOUTH LVL - AREA 6"),
        "p1r1c3": (600, 900, "EAST LVL - AREA 7"),
    }
    assert grid.label_size == 8 and not grid.notes
    devices = rg.read_devices(grid, words)
    sheet = rx.Sheet(
        page=1, drawing="001", width=1000.0, height=800.0, has_text=True, bands=grid.bands,
        devices=devices, bubbles=[], unison_links=0, columns=grid.columns, grid=grid,
    )  # fmt: skip
    riser = rx.Riser([sheet])
    levels = {c: uuid7() for c in ("01", "02")}
    norm = bx.Target(levels=levels, level_alias={"North L2": "02", "South": "01"})
    # a name that says something else than its row is reported, never given the row's level
    assert rg.name_levels(riser, norm) == ["EAST"]
    got = {c.key: (c.level_code, c.level_source) for c in grid.cells}
    assert got == {
        "p1r0c0": ("02", "alias"),
        "p1r0c1": ("02", "row"),  # no label
        "p1r0c2": ("02", "row"),  # `NORTH` says less than `NORTH L2`
        "p1r1c0": ("01", "alias"),
        "p1r1c1": ("01", "alias"),
        "p1r1c2": ("01", "alias"),
        "p1r1c3": (None, None),
    }
    # a name that is a level of the project needs no alias; an alias may carry the label's LVL
    assert rg.level_of_name("02", norm) == "02" and rg.level_of_name("LEVEL 1", norm) == "01"
    assert (
        rg.level_of_name("EAST", bx.Target(levels=levels, level_alias={"east lvl": "01"})) == "01"
    )
    assert rg.level_of_name("EAST", bx.Target(levels=levels, level_alias={"EAST": "07"})) is None

    read = {d.model_raw: d for d in devices}
    assert set(read) == {"ERP-FT-241P", "PI1002", "EBDK"}
    panel = read["ERP-FT-241P"]
    assert (panel.name, panel.band.key, panel.room) == ("LP-7", "p1r0c1", "ELEC. RM 2.104")
    assert [(a["model"], a["qty"]) for a in panel.accessories] == [
        ("ERP-FT-LVD", 1),
        ("ERP-RTO", 1),
    ]
    assert (read["PI1002"].qty, read["PI1002"].qty_source, read["PI1002"].room) == (3, "qty", None)
    # the EBDK stands left of every cell: the margin's, and `LOCATION TBD` besides
    assert (read["EBDK"].band.kind, read["EBDK"].location) == ("margin", "LOCATION TBD")
    assert [(n["note"], n["text"], n["band"]) for n in grid.notes] == [
        ("qty_unclaimed", "QTY: 09", "p1r0c1")
    ]
    res = rx.build(riser, rx.Target(levels=levels, bom_target=norm, file="grid.pdf"))
    by_model = {d.model_raw: d for d in res.drafts}
    assert by_model["ERP-FT-241P"].level_id == levels["02"]
    assert "cell" not in by_model["ERP-FT-241P"].source_ref  # the cell has no label
    assert (
        by_model["EBDK"].level_id is None and by_model["EBDK"].level_basis == "riser_location_tbd"
    )
    assert riser.stats()["unmatched_levels"] == ["EAST"]


def test_no_grid_without_dashed_rules():
    """Solid rules, a short dashed detail or one dashed line are no grid: the band layout reads
    the sheet (the Tower's riser has no dashed rule at all)."""
    solid = [((100.0, y), (900.0, y)) for y in (100.0, 400.0, 700.0)]
    assert rg.grid_of(1, [], solid, 1000.0, None) is None
    detail = _dashes(100, 100, 300, True) + _dashes(400, 100, 300, True)  # 18 dashes each
    assert rg.dashed_rules(detail) == ([], [])
    one_way = _dashes(100, 100, 900, True) + _dashes(400, 100, 900, True)
    assert rg.grid_of(1, [], one_way, 1000.0, None) is None


@needs_fixture
def test_the_tower_is_read_as_bands(analysed):
    """The grid is a second layout beside the bands: the Tower's sheets draw no dashed rule, so
    neither is a grid and its bands keep their keys."""
    assert all(s.grid is None for s in analysed.sheets)
    assert {b.kind for b in analysed.bands} == {"band"}
    assert analysed.sheets[0].bands[0].key == "p1c0b0"
    assert "unmatched_levels" not in analysed.stats()
    assert "layout" not in analysed.stats()["sheets"][0]
    assert "cell" not in analysed.stats()["sheets"][0]["bands"][0]
