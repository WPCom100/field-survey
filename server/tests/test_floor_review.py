"""Floor review (T237): the package one area of a placed level is sent to Claude as — the riser
crop per cluster of symbols, the plan overview and tiles with the pins named, and the data that
names every symbol (R…), device and connection (C…) — and the answer's findings by schema. No
database and no API: a level built from plain objects, a recorded answer replayed."""

import io  # noqa: I001
import uuid
from types import SimpleNamespace as NS

from PIL import Image
from pypdf import PdfWriter

from app.jobs import floor_review as fr
from conftest import HDR

LABELS = [
    {"text": "BP-EL3.244", "x": 2652.6, "y": 2867.5},
    {"text": "BP-EL3.245", "x": 4292.4, "y": 2773.1},
    {"text": "BP-EL3.254", "x": 2650.4, "y": 4588.5},
    {"text": "BP-EL3.255", "x": 4278.0, "y": 4586.5},
]


def _pdf(width: float, height: float) -> bytes:
    w = PdfWriter()
    w.add_blank_page(width=width, height=height)
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


def _level() -> fr.LevelData:
    lv = NS(id=uuid.uuid4(), level="02")
    other = NS(id=uuid.uuid4(), level="01")
    cell = "CONCOURSE LVL - AREA 44"

    def draft(model, bbox, name=None, qty=1, with_cell=True):
        ref = {
            "kind": "riser_symbol",
            "page": 1,
            "bbox": bbox,
            "label": model,
            **({"cell": cell} if with_cell else {}),
        }
        return NS(
            id=uuid.uuid4(),
            level_id=lv.id,
            model=model,
            name=name,
            qty=qty,
            state="accepted",
            source_ref=ref,
        )

    e1 = draft("EBDK", [900, 500, 60, 60])
    e2 = draft("EBDK", [1000, 500, 60, 60])
    panel = draft("ERP24-FT-241P", [1100, 500, 90, 30], name="H2NA-RP2")
    debc = draft(
        "DEBC-6", [20, 520, 60, 40], qty=5, with_cell=False
    )  # drawn in the margin, no cell
    far = NS(
        id=uuid.uuid4(),
        level_id=other.id,
        model="DIN28",
        name="DIN28 Area 44",
        qty=1,
        state="accepted",
        source_ref={"cell": "TICKETING LVL - AREA 44"},
    )
    drafts = {d.id: d for d in (e1, e2, panel, debc, far)}

    def device(no, model, at, ref, name=None, category="Emergency Equipment", level=lv):
        return NS(
            id=uuid.uuid4(),
            level_id=level.id,
            display_id=no,
            device=model,
            panel_name=name,
            category=category,
            library_type_id=None,
            pin={"x": at[0], "y": at[1], "sheet": "s"},
            baseline_ref_id=ref,
            drawing_position="Grid P3 / PC",
            room_location="B.P250.40",
        )

    d1 = device("02-11", "EBDK", (2000, 3000), e1.id)
    d2 = device("02-12", "EBDK", (2050, 3000), e2.id)
    d3 = device(
        "02-44",
        "ERP24-FT-241P",
        (2010, 3020),
        panel.id,
        name="H2NA-RP2",
        category="Power Distribution",
    )
    d4 = device("02-01", "DEBC-6", (1700, 3010), debc.id)
    elsewhere = device("02-90", "EBDK", (4300, 4600), None)  # another area: by where it stands
    down = device("01-35", "DIN28", (2000, 3400), far.id, category="Equipment Rack", level=other)
    power = uuid.uuid4()

    def cable(code, a, b, origin="riser", confirmed=False):
        cid = uuid.uuid4()
        end = lambda side, x: NS(  # noqa: E731
            side=side,
            device_id=x.id if hasattr(x, "display_id") else None,
            placeholder_id=x if isinstance(x, uuid.UUID) else None,
            draft_device_id=None,
        )  # noqa: E731
        return NS(id=cid, cable=code, origin=origin, endpoint_confirmed=confirmed), {
            "A": end("A", a),
            "B": end("B", b),
        }

    made = [
        cable("P", d1, d3),
        cable("277V", d1, power, confirmed=True),
        cable("N", d3, down),
        cable("U", d1, d2, origin="library"),
    ]
    line = NS(
        id=uuid.uuid4(),
        code="P",
        state="accepted",
        from_label="EBDK",
        to_label="H2NA-RP2",
        source_ref={"page": 1, "bbox": [960, 520, 12, 5]},
        candidates=[
            {"side": "from", "kind": "draft_device", "id": str(e1.id), "chosen": True},
            {"side": "to", "kind": "draft_device", "id": str(panel.id)},
        ],
    )
    sheet = NS(
        id=uuid.uuid4(),
        kind="display",
        blob="x",
        features={
            "boundary_labels": LABELS,
            "tags": [
                {"text": "EBDK", "x": 2003, "y": 2996},
                {"text": "ERP48-FT481P", "x": 2400, "y": 3000},
            ],
        },
    )
    return fr.LevelData(
        project=NS(id=uuid.uuid4(), name="IAH"),
        level=lv,
        sheet=sheet,
        plan_pdf=_pdf(5000, 5000),
        riser_pdf=_pdf(2700, 1700),
        levels={lv.id: "02", other.id: "01"},
        devices=[d1, d2, d3, d4, elsewhere, down],
        drafts=drafts,
        draft_cables=[line],
        cables={c.id: c for c, _ in made},
        ends={c.id: es for c, es in made},
        placeholders={power: "277v Power"},
        types={},
        areas=fr.sheet_areas(sheet.features),
    )


def test_the_sheets_areas_are_the_rows_and_columns_of_its_source_sheet_labels():
    areas = fr.sheet_areas({"boundary_labels": LABELS})
    assert sorted(areas) == ["244", "245", "254", "255"]
    x0, y0, x1, y1 = areas["244"]
    assert (x0, y0) == (-fr.INF, -fr.INF) and round(x1) == 3468 and round(y1) == 3704
    assert fr.sheet_areas({"boundary_labels": LABELS[:1]}) == {} and fr.sheet_areas({}) == {}


def test_an_area_is_packaged_with_its_symbols_devices_connections_and_drawings():
    data = _level()
    pkgs = fr.packages(data)
    assert [p.area for p in pkgs] == ["44", "55"]
    p = pkgs[0]
    # the cell's symbols in riser order, then the level's symbol with no cell (the DEBC-6 group)
    assert [
        (s["symbol"], s["model"], s["units"], s["has_cell"]) for s in p.data["riser_symbols"]
    ] == [
        ("R1", "EBDK", 1, True),
        ("R2", "EBDK", 1, True),
        ("R3", "ERP24-FT-241P", 1, True),
        ("R4", "DEBC-6", 5, False),
    ]
    assert p.data["riser_lines"] == [
        {
            "code": "P",
            "from": "R1",
            "to": "R3",
            "riser_text_from": "EBDK",
            "riser_text_to": "H2NA-RP2",
            "state": "accepted",
        }
    ]
    devices = {d["id"]: d for d in p.data["devices"]}
    assert sorted(devices) == ["02-01", "02-11", "02-12", "02-44"]
    assert devices["02-11"]["tied_to_symbol"] == "R1" and devices["02-11"][
        "plan_prints_nearby"
    ] == ["EBDK (5 pt)"]
    assert devices["02-01"]["tied_to_symbol"] == "R4"
    # every connection on them but the rule's Unison runs; a far end on another floor, a placeholder
    by_code = {c["code"]: c for c in p.data["connections"]}
    assert set(by_code) == {"P", "277V", "N"}
    assert by_code["P"]["from"] == "02-11 EBDK" and by_code["P"]["to"] == "02-44 H2NA-RP2"
    assert (
        by_code["277V"]["to"] == "[277v Power]" and by_code["277V"]["checked_against_riser"] is True
    )
    assert by_code["N"]["to"] == "01-35 DIN28 (Level 01)"
    # the names lead back to the records
    assert set(p.symbols) == {"R1", "R2", "R3", "R4"} and set(p.connections) == {"C1", "C2", "C3"}
    assert p.devices["02-44"] == next(d.id for d in data.devices if d.display_id == "02-44")
    # drawings: two riser crops (the margin group stands 800 pt from the rest), the plan overview, two tiles of it  # noqa: E501
    assert p.data["images"] == {"riser_crops": 2, "plan_overview": 1, "plan_tiles": 2}
    assert len(p.images) == 5
    assert sorted({d["plan_tile"] for d in p.data["devices"]}) == [1, 2]
    for png in p.images:
        img = Image.open(io.BytesIO(png))
        assert img.format == "PNG" and max(img.size) <= fr.PLAN_PX + 4
    # a device with no symbol belongs to the area it stands in; a group with no cell to the area its units stand in  # noqa: E501
    assert [d["id"] for d in pkgs[1].data["devices"]] == ["02-90"] and pkgs[1].data[
        "riser_symbols"
    ] == []
    assert [p.area for p in fr.packages(data, "55")] == ["55"]


def test_one_area_is_one_call_and_its_findings_come_back_by_schema():
    data = _level()
    [pkg] = fr.packages(data, "44")
    seen = {}
    answer = {
        "summary": "One EBDK is tied to the other's symbol.",
        "findings": [
            {
                "kind": "wrong_symbol",
                "subject": "02-12, R1",
                "statement": "02-12 stands beside H2NA-RP2; the riser draws R1 there.",
                "riser_evidence": "R1 has the P line to R3.",
                "plan_evidence": "02-12 is 41 pt from 02-44.",
                "confidence": 0.7,
                "change": {
                    "action": "tie_device_to_symbol",
                    "device": "02-12",
                    "symbol": "R1",
                    "connection": "",
                    "to_device": "",
                    "code": "",
                    "text": "Tie 02-12 to R1.",
                },
            }
        ],
    }

    class Client:
        def extract(self, **kw):
            seen.update(kw)
            return NS(data=answer)

    got = fr.review_area(Client(), pkg)
    assert got.data == answer
    assert (
        seen["schema"] is fr.SCHEMA and seen["system"] is fr.SYSTEM and seen["images"] == pkg.images
    )
    assert seen["label"] == "floor_review:02:44" and '"tied_to_symbol": "R2"' in seen["prompt"]
    # the schema names every kind of finding and change the review may return
    item = fr.SCHEMA["properties"]["findings"]["items"]["properties"]
    assert "wrong_symbol" in item["kind"]["enum"] and "unreadable" in item["kind"]["enum"]
    assert set(item["change"]["properties"]["action"]["enum"]) >= {
        "none",
        "tie_device_to_symbol",
        "move_connection_end",
        "add_connection",
        "remove_connection",
    }


# ------------------------------------------------------------------ the job (T238): needs the database  # noqa: E501


def _placed_level(session, store):
    import hashlib

    from sqlalchemy import select

    from app import projects
    from app.auth import upsert_user
    from app.blobs import object_key
    from app.ids import uuid7
    from app.models import Device, DraftDevice, ImportBatch, Level, Sheet

    user = upsert_user(session, "Landry")
    out = projects.create_project(
        session, projects.ProjectIn(name="IAH", levels=[projects.LevelIn(level="02")]), user
    )
    project_id = uuid.UUID(out.id)
    level = session.scalars(select(Level).where(Level.project_id == project_id)).one()
    plan, riser = _pdf(5000, 5000), _pdf(2700, 1700)
    sha = hashlib.sha256(plan).hexdigest()
    store.put_file(object_key(sha), io.BytesIO(plan), "application/pdf")
    store.put_file("imports/r/riser.pdf", io.BytesIO(riser), "application/pdf")
    session.add(
        Sheet(
            id=uuid7(),
            level_id=level.id,
            kind="display",
            blob=sha,
            features={"boundary_labels": LABELS, "tags": []},
        )
    )  # noqa: E501
    session.add(
        ImportBatch(
            id=uuid7(),
            project_id=project_id,
            kind="riser",
            job_state="done",
            files=[{"name": "riser.pdf", "key": "imports/r/riser.pdf"}],
        )
    )  # noqa: E501
    drafts = []
    for x in (900, 1000):
        ref = {
            "kind": "riser_symbol",
            "page": 1,
            "bbox": [x, 500, 60, 60],
            "cell": "CONCOURSE LVL - AREA 44",
        }  # noqa: E501
        d = DraftDevice(
            id=uuid7(),
            project_id=project_id,
            level_id=level.id,
            model="EBDK",
            qty=1,
            state="accepted",
            source_ref=ref,
        )  # noqa: E501
        drafts.append(d)
        session.add(d)
    session.flush()
    devices = []
    for n, (no, x) in enumerate((("02-11", 2000), ("02-12", 2050))):
        d = Device(
            id=uuid7(),
            level_id=level.id,
            display_id=no,
            category="Emergency Equipment",
            device="EBDK",  # noqa: E501
            pin={"x": x, "y": 3000, "sheet": "s"},
            baseline_ref_id=drafts[n].id,
        )  # noqa: E501
        devices.append(d)
        session.add(d)
    session.commit()
    return project_id, level.id, user, drafts, devices


class _FakeClaude:
    calls = 0

    def __init__(self, *a, **kw):
        pass

    def available(self):
        return True

    def totals(self):
        return {"model": "fake", "calls": type(self).calls, "cost_usd": 0.0}

    def extract(self, **kw):
        type(self).calls += 1
        return NS(
            data={
                "summary": "Two EBDKs; one is tied to the other's symbol.",
                "findings": [
                    {
                        "kind": "wrong_symbol",
                        "subject": "02-12, R1",
                        "statement": "02-12 is the riser's R1.",  # noqa: E501
                        "riser_evidence": "R1 is drawn first.",
                        "plan_evidence": "02-12 stands east.",
                        "confidence": 0.7,  # noqa: E501
                        "change": {
                            "action": "tie_device_to_symbol",
                            "device": "02-12",
                            "symbol": "R1",
                            "connection": "",  # noqa: E501
                            "to_device": "",
                            "code": "",
                            "text": "Tie 02-12 to R1.",
                        },
                    },
                    {
                        "kind": "plan_vs_riser",
                        "subject": "",
                        "statement": "The plan shows a revision cloud.",  # noqa: E501
                        "riser_evidence": "",
                        "plan_evidence": "A cloud.",
                        "confidence": 0.3,
                        "change": {
                            "action": "none",
                            "device": "",
                            "symbol": "",
                            "connection": "",
                            "to_device": "",
                            "code": "",
                            "text": "Check it.",
                        },
                    },  # noqa: E501
                ],
            }
        )  # noqa: E501


def test_a_review_writes_its_findings_as_open_review_items_and_nothing_else(
    session, store, factory, monkeypatch
):  # noqa: E501
    from sqlalchemy import select

    from app.jobs import runner
    from app.models import Device, ReviewItem

    project_id, level_id, user, drafts, devices = _placed_level(session, store)
    monkeypatch.setattr(fr.claude_api, "Claude", _FakeClaude)
    batch = fr.create_review_batch(session, project_id=project_id, level_id=level_id, user=user)
    # one review of a level at a time: a second ask returns the one queued
    assert (
        fr.create_review_batch(session, project_id=project_id, level_id=level_id, user=user).id
        == batch.id
    )  # noqa: E501
    batch_id = batch.id
    session.rollback()
    assert runner.run_batch(factory, store, batch_id, fr.review_level) == "done"
    session.expire_all()
    stats = session.get(type(batch), batch_id).stats
    assert (
        stats["level"] == "02"
        and stats["findings"] == 2
        and stats["by_kind"] == {"wrong_symbol": 1, "plan_vs_riser": 1}
    )  # noqa: E501
    assert stats["areas"][0]["area"] == "44" and stats["claude"]["model"] == "fake"
    items = session.scalars(
        select(ReviewItem).where(ReviewItem.project_id == project_id).order_by(ReviewItem.id)
    ).all()  # noqa: E501
    items.sort(key=lambda i: -i.candidates[0]["confidence"])
    assert [(i.kind, i.state, i.subject["lint_id"], i.subject["entity_kind"]) for i in items] == [
        ("lint", "open", "floor_review", "device"),
        ("lint", "open", "floor_review", "level"),
    ]
    first = items[0].candidates[0]
    assert items[0].subject["entity_id"] == str(devices[1].id) and items[0].level_id == level_id
    assert (
        first["area"] == "44" and first["confidence"] == 0.7 and first["batch_id"] == str(batch_id)
    )  # noqa: E501
    # the change names the records: the device to re-tie and the riser symbol's draft
    assert first["change"]["action"] == "tie_device_to_symbol"
    assert first["change"]["device_id"] == str(devices[1].id) and first["change"][
        "draft_id"
    ] == str(drafts[0].id)  # noqa: E501
    # the review edits nothing: the device is tied as it was
    assert session.get(Device, devices[1].id).baseline_ref_id == drafts[1].id

    # a second run closes the first run's open findings and writes its own
    again = fr.create_review_batch(session, project_id=project_id, level_id=level_id, user=user)
    again_id = again.id
    assert again_id != batch_id
    session.rollback()
    assert runner.run_batch(factory, store, again_id, fr.review_level) == "done"
    session.expire_all()
    items = session.scalars(
        select(ReviewItem).where(ReviewItem.project_id == project_id).order_by(ReviewItem.id)
    ).all()  # noqa: E501
    assert sorted(i.state for i in items) == ["dismissed", "dismissed", "open", "open"]
    assert {str(i.resolution) for i in items if i.state == "dismissed"} == {
        str({"superseded_by": str(again_id)})
    }
    assert session.get(type(batch), again_id).stats["superseded"] == 2


def test_the_route_queues_a_review_and_a_level_of_another_project_is_refused(
    session, store, client
):  # noqa: E501
    project_id, level_id, _, _, _ = _placed_level(session, store)
    r = client.post(
        "/imports/floor-review",
        json={"project_id": str(project_id), "level_id": str(level_id)},
        headers={**HDR, "X-Survey-User": "Landry"},
    )  # noqa: E501
    assert r.status_code == 202, r.text
    assert r.json()["kind"] == "floor_review" and r.json()["job_state"] == "queued"
    assert r.json()["files"][0]["level_id"] == str(level_id)
    bad = client.post(
        "/imports/floor-review",
        json={"project_id": str(uuid.uuid4()), "level_id": str(level_id)},
        headers={**HDR, "X-Survey-User": "Landry"},
    )  # noqa: E501
    assert bad.status_code == 404
