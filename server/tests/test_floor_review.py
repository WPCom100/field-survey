"""Floor review (T237): the package one area of a placed level is sent to Claude as — the riser
crop per cluster of symbols, the plan overview and tiles with the pins named, and the data that
names every symbol (R…), device and connection (C…) — and the answer's findings by schema. No
database and no API: a level built from plain objects, a recorded answer replayed."""

import io
import uuid
from types import SimpleNamespace as NS

from PIL import Image
from pypdf import PdfWriter

from app.jobs import floor_review as fr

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
