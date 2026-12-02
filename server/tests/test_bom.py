"""BOM extraction (T42, PLAN §7.2): `fixtures/BOM.pdf` end to end — the text pages, page 3 by
OCR, the drafts with their candidates, accessories, racks, levels and excluded lines — the
Material List format on `fixtures/15090056-BOM.pdf`, the job, and the `/imports` route."""

import json
import re
import uuid

import pytest
from conftest import HDR, SERVER_DIR
from sqlalchemy import select

from app import ocr, projects
from app.auth import upsert_user
from app.ids import uuid7
from app.jobs import bom, runner
from app.jobs import bom_extract as bx
from app.models import DraftDevice, ImportBatch, Level, LibraryType, Op, Vocab

FIXTURE = SERVER_DIR.parent / "fixtures" / "BOM.pdf"
AZLE = SERVER_DIR.parent / "fixtures" / "15090056-BOM.pdf"
needs_fixture = pytest.mark.skipif(
    not FIXTURE.exists(), reason=f"golden fixture missing: {FIXTURE} (CLAUDE.md §6)"
)
needs_azle = pytest.mark.skipif(
    not AZLE.exists(), reason=f"golden fixture missing: {AZLE} (CLAUDE.md §6)"
)
needs_iah = pytest.mark.skipif(
    not (SERVER_DIR.parent / "fixtures" / "IAH_15090576-MATERIALS.pdf").exists(),
    reason="golden fixture missing: fixtures/IAH_15090576-MATERIALS.pdf (CLAUDE.md §6)",
)
needs_ocr = pytest.mark.skipif(
    not ocr.available(),
    reason="tesseract is not installed (app/ocr.py: TESSERACT_CMD, PATH or the Windows default)",
)

TOWER_LEVELS = ("B2", "B1", "01", "02", "03", "04", "06", "06M")
TEXT_PAGE_LINES = {1: 57, 2: 35, 4: 42, 5: 42, 6: 15}
"""Rows per text page (Phase 1f: 258 lines in all, 67 of them on the OCR page)."""


def _no_ocr(_pdf: bytes, _page: int, **_kw) -> list[ocr.Word]:
    return []


@pytest.fixture(scope="module")
def parsed():
    """Lines of the BOM: page 3 by tesseract when it is installed, else left out."""
    if not FIXTURE.exists():
        pytest.skip(f"golden fixture missing: {FIXTURE} (CLAUDE.md §6)")
    data = FIXTURE.read_bytes()
    lines, pages = bx.parse(data, ocr.ocr_page if ocr.available() else _no_ocr)
    return lines, pages


def target(**kw) -> bx.Target:
    return bx.Target(levels={code: uuid7() for code in TOWER_LEVELS}, **kw)


def by_ref(lines, page, line):
    return next(ln for ln in lines if ln.page == page and ln.line == line)


def draft_at(result, page, line):
    return next(d for d in result.drafts if d.line.page == page and d.line.line == line)


# ----------------------------------------------------------------- the lines


@needs_fixture
def test_text_pages_parse_every_row(parsed):
    lines, pages = parsed
    assert [(p.page, p.extraction) for p in pages if p.page != 3] == [
        (1, "text"),
        (2, "text"),
        (4, "text"),
        (5, "text"),
        (6, "text"),
    ]
    counts = {}
    for ln in lines:
        if ln.page != 3:
            counts[ln.page] = counts.get(ln.page, 0) + 1
    assert counts == TEXT_PAGE_LINES
    assert all(
        ln.extraction == "text" and ln.confidence == bx.TEXT_CONFIDENCE
        for ln in lines
        if ln.page != 3
    )
    # the four jobs and the VENUE rows that group them
    assert {ln.job for ln in lines if ln.page in (1, 2)} == {"15076538", "15076539"}
    assert {ln.job for ln in lines if ln.page in (4, 5, 6)} == {"15084074"}
    venues = [ln.description for ln in lines if ln.kind == "venue" and ln.page != 3]
    assert venues[:4] == ["Level B2 - 12", "Level 1", "Level 5", "Link to P-CCS in other building"]
    assert len(venues) == 19
    # a line, verbatim
    erp = by_ref(lines, 1, 30)
    assert (erp.part_number, erp.model, erp.qty) == ("7123A1122", "ERP24-FT-241P", 9)
    assert erp.description == "ERP24-FT MK2 ENCLOSURE W/24 1P RELAYS"
    assert erp.venue == "Level B2 - 12"
    assert erp.source_ref()["bbox"][0] < 20 and erp.source_ref()["page"] == 1
    # the doubled title-block glyphs of pp.4–6 never leak into a row
    rack = by_ref(lines, 1, 100)
    assert rack.model == "18U RACK"
    wd = by_ref(lines, 4, 130)
    assert wd.model == "P-DOC-W-WD-4" and wd.qty == 8 and wd.venue == "Floor B1"
    # a venue runs on past the page break (FLOOR 6 → p.5, FLOOR 21 → p.6)
    assert by_ref(lines, 5, 360).venue == "FLOOR 6"
    assert by_ref(lines, 6, 790).venue == "FLOOR 21"
    assert by_ref(lines, 6, 840).venue == "FLOOR 27"
    assert by_ref(lines, 6, 920).venue == "FLOOR 27"


@needs_fixture
@needs_ocr
def test_page3_by_ocr(parsed):
    """Phase 1f: 67/67 lines recovered from the image-only page (two tables side by side)."""
    lines, pages = parsed
    page3 = next(p for p in pages if p.page == 3)
    assert page3.extraction == "ocr"
    rows = [ln for ln in lines if ln.page == 3]
    assert len(rows) == 67
    assert len(lines) == 258
    assert [ln.line for ln in rows[:3]] == [10, 20, 30]
    assert [ln.column for ln in rows].count(0) == 46 and [ln.column for ln in rows].count(1) == 21
    assert {ln.job for ln in rows} == {"15084073"}
    assert [ln.description for ln in rows if ln.kind == "venue"] == [
        "FLOOR 1",
        "FLOOR 2",
        "FLOOR 9",
        "FLOOR 10",
        "FLOOR 15",
        "FLOOR 16",
        "FLOOR 19",
        "FLOOR 20",
    ]
    assert all(0 < ln.confidence <= bx.OCR_CONFIDENCE_CAP for ln in rows)
    first = by_ref(lines, 3, 20)
    assert (first.part_number, first.model, first.qty, first.venue) == (
        "7179A1007",
        "UFMP4",
        7,
        "FLOOR 1",
    )
    assert by_ref(lines, 3, 250).qty == 47
    assert by_ref(lines, 3, 100).model == "P-DOC-C-SR-4"
    assert by_ref(lines, 3, 40).model == "PI1002-4Z"  # the `P11002` fix
    assert by_ref(lines, 3, 440).model == "ERN4-W-120"
    assert by_ref(lines, 3, 470).model == "URTO" and by_ref(lines, 3, 470).venue == "FLOOR 16"
    assert by_ref(lines, 3, 670).part_number.startswith("DATA")
    # the grey-banded row Tesseract 5.4 on Windows reads as `‘630` (T109)
    row630 = by_ref(lines, 3, 630)
    assert (row630.model, row630.qty, row630.venue, row630.column) == (
        "P-DOC-C-SR-4",
        1,
        "FLOOR 20",
        1,
    )
    # every row's quantity was read as a number
    assert all(ln.qty is not None for ln in rows)


# ---------------------------------------------------------------- the drafts


@pytest.fixture(scope="module")
def result(parsed):
    lines, _ = parsed
    return bx.build(lines, target())


@needs_fixture
def test_drafts_from_the_text_pages(result):
    text = [d for d in result.drafts if d.line.page != 3]
    assert len(text) == 74
    racks = [d for d in text if d.role == "equipment_rack"]
    assert {d.category for d in racks} == {"Equipment Panels"}  # T115: the D196 category
    assert len(racks) == 3
    # rack component lines fold into one Equipment rack draft named by its ERn4 enclosure
    level1 = draft_at(result, 1, 100)
    assert level1.model == "ERN4-RM-120" and level1.model_raw == "ERN4-RM-120"
    assert level1.level_code == "01" and level1.level_basis == "venue"
    components = [a for a in level1.accessories if a["role"] == "component"]
    assert len(components) == 18
    assert {a["model"] for a in components} >= {"P-ACP3", "P-SPM-E", "MSCX10 Mk3", "MAP S1000R"}
    assert all(a["source_ref"]["line"] for a in components)
    # `Level 5` is the 06M rack (level_alias)
    level5 = draft_at(result, 1, 320)
    assert level5.level_code == "06M" and level5.level_id == result_levels(result)["06M"]
    assert len(level5.accessories) == 15
    # a floor the project does not have keeps its code, no level
    level28 = draft_at(result, 2, 80)
    assert level28.level_id is None and level28.level_basis == "level_not_in_project"
    assert level28.level_code == "28"
    # pooled venues wait for the riser (D10): no level, confidence halved → flagged
    pooled = [d for d in text if d.level_basis == "pooled_venue"]
    assert len(pooled) == 15
    assert all(d.level_id is None and d.confidence < 0.7 for d in pooled)
    assert draft_at(result, 1, 80).model == "EBDK" and draft_at(result, 1, 80).qty == 15
    # models: suffix stripped, model_map; a sensor keeps the range it prints (D326)
    wd = draft_at(result, 4, 130)
    assert (wd.model, wd.model_raw, wd.candidates) == ("P-DOC-W", "P-DOC-W-WD-4", ["P-DOC-W"])
    sr = draft_at(result, 4, 50)
    assert sr.model == "P-DOC-C-SR" and sr.candidates == ["P-DOC-C-SR"]
    assert sr.conflicts == [] and sr.level_code == "B2"
    ts = draft_at(result, 1, 530)
    assert ts.model == "P-TS7-E" and (ts.role, ts.category) == ("touchscreen", "Touchscreen")
    assert [a["model"] for a in ts.accessories] == ["P-LCD-FBB"]
    nsps = draft_at(result, 4, 20)
    assert nsps.model == "P-NSPS-D" and (nsps.role, nsps.category) == ("nsps", "Equipment")
    # levels by venue
    assert (
        draft_at(result, 4, 145).level_code == "03"
        and draft_at(result, 4, 145).level_basis == "venue"
    )
    ufmp = draft_at(result, 4, 145)
    assert (ufmp.role, ufmp.category) == ("foundry_panel", "Power Distribution")
    assert ufmp.row()["role"] == "foundry_panel"
    assert draft_at(result, 4, 340).level_code == "06" and not draft_at(result, 4, 340).conflicts
    assert draft_at(result, 5, 360).level_code == "06"  # carried over the page break
    floor11 = draft_at(result, 5, 380)
    assert floor11.level_id is None and floor11.level_basis == "level_not_in_project"
    # accessories (D27): faceplates on their stations, option cards on the ERP, AD parts on UHCI
    for d in text:
        if d.role == "station":
            plates = [a for a in d.accessories if a["model"] == "1IFP"]
            assert len(plates) == 1 and plates[0]["qty"] == d.qty, d.line
    erp48 = draft_at(result, 1, 40)
    assert {(a["model"], a["qty"]) for a in erp48.accessories} == {
        ("ERP-FT-LVD", 21),
        ("ERP-RTO", 15),
    }
    uhci = draft_at(result, 4, 250)
    assert (uhci.role, uhci.category) == ("sensor", "Sensor")
    assert sorted(a["model"] for a in uhci.accessories) == ["AD-C18E-00-2A", "AD-C18R-0P-2A"]
    assert draft_at(result, 5, 380).accessories[0]["model"] == "ERM VDK"
    assert draft_at(result, 5, 410).accessories[0]["model"] == "DIN14"
    # excluded lines stay listed with a reason (D12)
    reasons = {}
    for e in result.excluded:
        if e.line.page != 3:
            reasons[e.reason] = reasons.get(e.reason, 0) + 1
    assert reasons == {"service line": 10, "hardware kit": 3, "bracket": 1}
    bracket = next(e for e in result.excluded if e.reason == "bracket")
    assert bracket.out()["model"] == "AD-ST18A" and bracket.out()["source_ref"]["line"] == 251
    # the row an op carries: plain JSON with every draft_device column it fills
    row = sr.row()
    json.dumps(row, default=str)  # the job's `jsonable` turns the level id into text
    assert row["candidates"] is None and row["state"] == "proposed"  # one model: no choice
    assert row["source_ref"] == {
        "kind": "bom_line",
        "job": "15084074",
        "page": 4,
        "line": 50,
        "bbox": row["source_ref"]["bbox"],
        "venue": "Floor B2",
        "level_code": "B2",
    }
    assert wd.row()["candidates"] is None and wd.row()["conflicts"] is None
    assert level1.row()["accessories"][0]["role"] == "component"


def result_levels(result) -> dict[str, uuid.UUID]:
    return {d.level_code: d.level_id for d in result.drafts if d.level_id is not None}


@needs_fixture
@needs_ocr
def test_drafts_of_the_whole_bom(result):
    """Phase 1f counted 113 drafts, 56 accessory lines and 17 excluded lines; the accessory and
    excluded counts match. Its `device_drafts.json` is not in the repo, and its five extra
    drafts are rack component lines this pass folds into their rack (PLAN §7.2)."""
    stats = result.stats()
    assert stats["accessory_lines"] == 56
    assert stats["excluded"] == 17
    assert stats["drafts"] == 108
    assert stats["racks"] == 4
    assert stats["venues"] == 27 and stats["pooled_venues"] == 4
    assert stats["component_lines"] == 50
    # the wall-mount ERn4 on FLOOR 16 is a rack too: processors fold in, the ride-thru is a part
    f16 = draft_at(result, 3, 440)
    assert f16.role == "equipment_rack" and f16.model == "ERN4-W-120"
    assert f16.level_code == "16" and f16.level_basis == "level_not_in_project"
    assert [(a["model"], a["role"]) for a in f16.accessories] == [
        ("P-ACP3", "component"),
        ("P-SPM-E", "component"),
        ("URTO", "accessory"),
    ]
    floor1 = [d for d in result.drafts if d.line.page == 3 and d.line.venue == "FLOOR 1"]
    assert [d.model for d in floor1] == ["UFMP4", "PI1002", "PI1004", "PI1104", "P-DOC-C-SR"]
    assert all(d.extraction == "ocr" and 0.5 < d.confidence <= 0.9 for d in floor1)
    assert draft_at(result, 3, 20).accessories[0]["model"] == "ERM VDK"
    assert draft_at(result, 3, 200).accessories[0]["model"] == "DIN14"
    assert stats["drafts_by_level"]["(pool)"] == 15


CATALOGUE = [
    # the BOM's rack lines as the T111 DaVinci import files them (library.json, 2026-10-13)
    bx.LibraryModel(
        "18URack",
        "Equipment Panels",
        aliases=("18U Equipment Rack", "PJE1098-FIN"),
        role="equipment_rack",
        accessories=("18U-VD", "2100K1003", "18U Rack Center Section", "SGE1552"),
    ),
    bx.LibraryModel("SGE1552", None, aliases=("8 Outlet Strip",), accessory_only=True),
    bx.LibraryModel(
        "ERn4-RM-120",
        "Equipment",
        aliases=("ERn4 Rack-mount", "7180A1023"),
        role="equipment_rack",
        accessories=("ERn-BM", "P-ACP (7180A1029)", "P-SPM-E (7182A1701)"),
    ),
    bx.LibraryModel(
        "ERn4-W",
        "Equipment",
        aliases=("ERn4", "ERN4-W-120"),
        role="equipment_rack",
        accessories=("ERn-BM", "P-SPM-E (7182A1701)", "UBPO (7180A1003)"),
    ),
    # the DRd's P-SPM-E holds the model; the ERn4's is renamed `P-SPM-E (7182A1701)` (D197)
    bx.LibraryModel("P-SPM-E", None, aliases=("P-SPM-E (DRd)", "7182A1701"), accessory_only=True),
    bx.LibraryModel("MSCX10 Mk3", "Equipment", role="other"),
    bx.LibraryModel("2100K1006", "Equipment", role="other"),
    bx.LibraryModel("MAP BR1", "Equipment", role="other"),
    bx.LibraryModel("RSN-DMX4-T-RACK", "Equipment", role="other"),
    bx.LibraryModel("RSN-DMX4-T", "Equipment", role="other"),
    bx.LibraryModel("MAP S1000R", "Equipment", role="other"),
    bx.LibraryModel(
        "P-TS7-E",
        "Touchscreen",
        role="touchscreen",
        accessories=("P-LCD-FBB", "P-LCD-SBB", "P-LCD-SLBB"),
    ),
    bx.LibraryModel("P-LCD-SBB", None, accessory_only=True),
    bx.LibraryModel("P-LCD-SLBB", None, accessory_only=True),
]


@needs_fixture
@needs_ocr
def test_the_catalogue_keeps_accessories_off_the_drafts(parsed):
    """T126 (D229): with the DaVinci catalogue in the library, rack parts stay in their rack —
    an accessory-only line (SGE1552, P-SPM-E) attaches to the rack whose type lists it, the
    catalogue's `Equipment` gear (role `other`) and the ERn4 stay components — so the drafts are
    the bare pass's 108, not 134."""
    lines, _ = parsed
    stats = bx.build(lines, target(library=CATALOGUE)).stats()
    assert stats["drafts"] == 108 and stats["racks"] == 4
    assert stats["accessory_lines"] == 63  # 56 + SGE1552 ×3 + P-SPM-E ×4
    assert stats["component_lines"] == 43
    assert stats["excluded"] == 17
    result = bx.build(lines, target(library=CATALOGUE))
    level1 = draft_at(result, 1, 100)
    assert level1.model == "ERN4-RM-120"
    assert {(a["model"], a["role"]) for a in level1.accessories} >= {
        ("SGE1552", "accessory"),  # 18URack lists it: the rack opened on its `18U RACK` line
        ("P-SPM-E", "accessory"),  # the ERn4 lists its renamed `P-SPM-E (7182A1701)`
        ("MSCX10 Mk3", "component"),
        ("ERN4-RM-120", "component"),
    }
    f16 = draft_at(result, 3, 440)
    assert [(a["model"], a["role"]) for a in f16.accessories] == [
        ("P-ACP3", "component"),
        ("P-SPM-E", "accessory"),
        ("URTO", "accessory"),
    ]


def _item(line: int, model: str, venue: str = "Level 1", qty: int = 1) -> bx.Line:
    return bx.Line(
        page=1,
        line=line,
        part_number=model,
        description="",
        model=model,
        qty=qty,
        bbox=(0, 0, 1, 1),
        extraction="text",
        confidence=0.95,
        job="1",
        venue=venue,
    )


def test_an_accessory_only_line_is_never_a_draft():
    """T126 (D229): a line of an accessory-only type attaches to the nearest line whose type
    lists it (preceding first), else is excluded — even when the model rule would read it as a
    device (`P-LCD-SBB` matches the touchscreen rule)."""
    t = target(library=CATALOGUE)
    lines = [
        _item(10, "P-TS7-E", qty=2),
        _item(20, "P-LCD-SBB", qty=2),
        _item(30, "PI1002"),
        _item(40, "P-TS7-E"),
        # another venue with no touchscreen: nowhere to go
        _item(50, "P-LCD-SLBB", venue="Level 2"),
    ]
    result = bx.build(lines, t)
    assert [(d.line.line, d.model) for d in result.drafts] == [
        (10, "P-TS7-E"),
        (30, "PI1002"),
        (40, "P-TS7-E"),
    ]
    assert [(a["model"], a["qty"], a["role"]) for a in result.drafts[0].accessories] == [
        ("P-LCD-SBB", 2, "accessory")
    ]
    assert not result.drafts[2].accessories
    assert result.accessory_lines == 1
    assert [(e.model, e.reason) for e in result.excluded] == [
        ("P-LCD-SLBB", "accessory without a parent line")
    ]
    # without the catalogue the model rule still reads P-LCD-SBB as a touchscreen (pre-T111)
    bare = bx.build(lines, target())
    assert "P-LCD-SBB" in [d.model for d in bare.drafts]


@needs_fixture
def test_vocabulary_and_library_override_the_defaults(parsed):
    """Project `vocab(model_map)` / `vocab(level_alias)` rows and the device-type library win."""
    lines, _ = parsed
    t = target(
        model_map={"P-DOC-C-SR": "P-DOC-C-LR", "PI1104": "PI1104-F"},
        level_alias={"FLOOR 11": "02"},
        library=[bx.LibraryModel("UFMP4", "Relay panel", aliases=("Foundry 4-circuit panel",))],
    )
    res = bx.build(lines, t)
    sr = draft_at(res, 4, 50)
    assert sr.model == "P-DOC-C-LR" and sr.candidates == ["P-DOC-C-LR"]  # mapped, D326
    assert draft_at(res, 4, 180).model == "PI1104-F"
    f11 = draft_at(res, 5, 420)
    assert f11.level_code == "02" and f11.level_id == t.levels["02"] and f11.level_basis == "venue"
    # the type's (old-spelled) category names the role and is written canonical (T115)
    assert (draft_at(res, 4, 145).role, draft_at(res, 4, 145).category) == (
        "relay_panel",
        "Power Distribution",
    )
    # a split floor (03 with a 03M): panels on 03 are flagged for 03M, stations are not
    split = bx.Target(levels={**target().levels, "03M": uuid7()})
    res2 = bx.build(lines, split)
    assert draft_at(res2, 4, 145).conflicts == ["level:03/03M"]
    assert draft_at(res2, 4, 150).conflicts == ["level:03/03M"]  # the NSPS too
    assert not draft_at(res2, 4, 160).conflicts
    assert not draft_at(result_of(lines), 4, 145).conflicts  # no mezzanine: no flag


def result_of(lines):
    return bx.build(lines, target())


def test_venue_parsing():
    assert bx.parse_venue("Level 1") == bx.Venue("Level 1", ("01",), False)
    assert bx.parse_venue("FLOOR B2") == bx.Venue("FLOOR B2", ("B2",), False)
    assert bx.parse_venue("Level B2 - 12") == bx.Venue("Level B2 - 12", ("B2", "12"), True)
    assert bx.parse_venue("Level 16, 22") == bx.Venue("Level 16, 22", ("16", "22"), True)
    link = bx.parse_venue("Link to P-CCS in other building")
    assert link.pooled and link.codes == ()


def test_ocr_number_specks():
    """T109: specks at the ends of an OCR'd number are noise; the text layer stays strict."""
    for text in ("‘630", "630’", "|630", "'630.", "“630”"):
        assert bx._int(text, ocr=True) == 630
    assert bx._int("‘630") is None
    assert bx._int("1,000", ocr=True) == 1000
    assert bx._int("6‘30", ocr=True) is None  # inside the number it is not a speck
    assert bx._int("‘", ocr=True) is None


def test_model_normalisation():
    t = target()
    assert bx.normalise_model("PI1002-4Z", t).model == "PI1002"
    assert bx.normalise_model("P-TS7-E-5", t).model == "P-TS7-E"
    assert bx.normalise_model("ERP24-FT-241P", t).model == "ERP24-FT-241P"
    assert bx.normalise_model("CBS350-24P-4G-NA", t).model == "CBS350-24P-4G-NA"
    assert bx.normalise_model("P-NSPS-D-KIT", t).model == "P-NSPS-D"
    lr = bx.normalise_model("P-DOC-C-LR-5", t)
    assert lr.candidates == ["P-DOC-C-LR"] and lr.conflicts == []  # D326: no choice alone
    assert bx.range_differs("P-DOC-C-SR", "P-DOC-C-LR") and not bx.range_differs(
        "P-DOC-C-SR", "P-DOC-C-SR"
    )
    assert not bx.range_differs("P-DOC-C-SR", "P-LS")
    assert bx.fix_ocr_model("P11002-4Z") == "PI1002-4Z"
    assert bx.classify("UHCI-WM", t) == bx.Kind("sensor", "Sensor")
    assert bx.classify("SGE1552", t) is None


def test_classify_by_library_role():
    """T115 (D201): a type's role first, else the role its category names, else the model's;
    the category is the type's, canonicalised, else the role's."""
    lib = [
        # DaVinci's spelling: `Equipment` names several roles, the type carries `nsps`
        bx.LibraryModel("P-NSPS-D", "Equipment", role="nsps"),
        # a `Power Distribution` type with no role yet: the model says relay panel
        bx.LibraryModel("ERP24-FT-241P", "Power Distribution"),
        # a gateway: `Equipment`, no role, no model rule → other, still a device
        bx.LibraryModel("P-GWY", "Equipment"),
        # the role overrides what the model rule would say
        bx.LibraryModel("UFMP8", "Power Distribution", role="relay_panel"),
        bx.LibraryModel("ERn4-RM-120", "Equipment rack"),
    ]
    t = bx.Target(levels={}, library=lib)
    assert bx.classify("P-NSPS-D", t) == bx.Kind("nsps", "Equipment")
    assert bx.classify("ERP24-FT-241P", t) == bx.Kind("relay_panel", "Power Distribution")
    assert bx.classify("P-GWY", t) == bx.Kind("other", "Equipment")
    assert bx.classify("UFMP8", t) == bx.Kind("relay_panel", "Power Distribution")
    assert bx.classify("ERN4-RM-120", t) == bx.Kind("equipment_rack", "Equipment Panels")
    # no type: the model rule and the role's category (the rename ruling's table)
    bare = bx.Target(levels={})
    assert bx.classify("ERP48-FT-481P", bare) == bx.Kind("relay_panel", "Power Distribution")
    assert bx.classify("EBDK", bare) == bx.Kind("ebdk", "Emergency Equipment")
    assert bx.classify("PI1002", bare) == bx.Kind("station", "Station")


# --------------------------------------------------------- the Material List


@needs_azle
@needs_ocr
def test_material_list_goes_to_the_project_pool():
    """The scanned ETC order form (format example only, D4): items over two or three rows, no
    venue, sub-items as accessories."""
    data = AZLE.read_bytes()
    lines, pages = bx.parse(data, ocr.ocr_page)
    assert [p.extraction for p in pages] == ["ocr"] * 4
    assert {ln.job for ln in lines} == {"15090056"}
    assert all(ln.kind == "item" and ln.venue is None for ln in lines)
    first = by_ref(lines, 1, 20)
    assert (first.part_number, first.qty) == ("7131A1075", 1)
    assert first.model.endswith("Q48")  # the scan's `IQ48` reads as `1Q48`: a breaker panel
    assert first.description.startswith("SNSR") and "120V" in first.description
    assert by_ref(lines, 1, 50).qty == 43
    assert by_ref(lines, 1, 50).part_number == "CB852-2"
    assert by_ref(lines, 2, 270).delivers_for == 260
    assert by_ref(lines, 2, 280).delivers_for == 260
    res = bx.build(lines, target())
    assert all(d.level_id is None and d.level_basis == "project_pool" for d in res.drafts)
    station = draft_at(res, 2, 260)
    assert station.model == "EPS05" and station.role == "station"
    assert sorted(a["model"] for a in station.accessories) == ["EPS05-ELEC", "EPS05-FP"]
    assert any(e.line.part_number == "7131A1075" for e in res.excluded)  # the breaker panel
    assert any(e.line.part_number == "N4036" for e in res.excluded)  # a Cat5 cable
    # T219: the item at the foot of p.2 keeps its `Model:` and description from p.3, never the
    # footer; the service lines are excluded as such
    carried = by_ref(lines, 2, 310)
    assert carried.delivers_for == 290 and carried.description.startswith("COLORSOURCE")
    reasons = {e.line.line: e.reason for e in res.excluded}
    assert reasons[380] == reasons[390] == reasons[400] == "service line"
    assert (len(res.drafts), len(res.excluded)) == (1, 39)


# ------------------------------------------------- the IAH Material List (T219)

IAH = SERVER_DIR.parent / "fixtures" / "IAH_15090576-MATERIALS.pdf"

IAH_CATALOGUE = [
    # as the DaVinci import types them (`role_of_davinci`): a DEBC and a simple network box are
    # `other`, the DIN rail enclosures `equipment_rack`, the gateways and rack gear `other`
    bx.LibraryModel("DEBC-6", "Emergency Equipment", role="other"),
    bx.LibraryModel("SNB16F", "Equipment Panels", role="other"),
    bx.LibraryModel("RSN-DMX4-DIN", "Equipment", role="other"),
    bx.LibraryModel("RSN-OPTO-8DIN", "Equipment", role="other"),
    bx.LibraryModel("DIN28", "Equipment Rack", role="equipment_rack"),
    bx.LibraryModel("DIN14", "Equipment Rack", role="equipment_rack"),
    bx.LibraryModel("DIN8", "Equipment Rack", role="equipment_rack"),
    bx.LibraryModel("P-NSPS-D", "Equipment", role="nsps"),
    bx.LibraryModel("M-TS8", "Touchscreen", role="touchscreen"),
    bx.LibraryModel("MSCX50-VCC Mk3", "Equipment", role="other"),
    bx.LibraryModel("RSN-DMX8-T", "Equipment", role="other"),
    bx.LibraryModel("C1300-24P-4G", "Equipment", role="other"),
    bx.LibraryModel("MAP BR1", "Equipment", role="other"),
    bx.LibraryModel("2100K1006", "Equipment", aliases=("ARCH PATCH",), role="other"),
    bx.LibraryModel("N3GA-RM", None, accessory_only=True),
]

IAH_SERVICE = {565, 575, 585, 595, 605, 615, 625, 635, 645, 655, 665, 675, 685, 695, 705, 715}
IAH_SERVICE |= {725, 735, 820, 840, 970}  # the VENUE rows: visits and change-order markers
IAH_SERVICE |= {570, 580, 590, 600, 610, 620, 630, 640, 650, 660, 670, 680, 690, 700, 710}
IAH_SERVICE |= {720, 730, 740, 850, 980}  # the S-… day lines
IAH_SERVICE |= {10, 750, 760, 770, 780, 790, 800, 960}  # drawings, warranty, energisation…

IAH_DRAFTS = [
    (20, "ERP24-FT-121P", "relay_panel", 5),
    (30, "ERP24-FT-241P", "relay_panel", 7),
    (40, "ERP48-FT-481P", "relay_panel", 17),
    (80, "UFMP4", "foundry_panel", 19),
    (90, "UFMP8", "foundry_panel", 34),
    (100, "EBDK", "ebdk", 8),
    (110, "35U RACK", "equipment_rack", 1),
    (320, "SNB16F", "other", 4),
    (350, "P-DOC-C-SR", "sensor", 165),
    (360, "P-DOC-C-LR", "sensor", 65),
    (370, "P-DOC-SM2", "sensor", 7),
    (390, "PI1002", "station", 104),
    (410, "PI1004", "station", 1),
    (430, "P-TS7-E", "touchscreen", 1),
    (450, "P-LS", "sensor", 16),
    (460, "P-NSPS-D", "nsps", 10),
    (470, "P-TS18", "touchscreen", 1),
    (490, "DIN28", "equipment_rack", 4),  # T229: the DIN boxes are the devices
    (510, "DIN14", "equipment_rack", 2),
    (522, "DIN8", "equipment_rack", 7),
    (860, "DEBC-6", "other", 11),
    (870, "EBDK", "ebdk", 2),
    (930, "M-TS8", "touchscreen", 2),
    (950, "PI1002", "station", 6),
]
"""T219 (D318): the IAH order's drafts by line, model, role and quantity, all in the pool."""

IAH_RACK = {120, 130, 140, 150, 160, 180, 210, 220, 230, 240, 250, 260, 270, 280, 290, 310}
"""The 35U rack's components from the order's rack section (170, its hardware kit, is excluded;
320 SNB16F is a device of its own and 330 its fibre kit)."""


@pytest.fixture(scope="module")
def iah():
    if not IAH.exists():
        pytest.skip(f"golden fixture missing: {IAH} (CLAUDE.md §6)")
    lines, pages = bx.parse(IAH.read_bytes(), None)
    return lines, pages


def test_iah_lines_whole(iah):
    """(a) every quantity, the three-digit ones that start left of the band included; (d) an item
    whose `Model:` or description row is on the next page keeps it, never the footer."""
    lines, pages = iah
    assert [p.extraction for p in pages] == ["text"] * 9
    assert len(lines) == 116
    assert {ln.job for ln in lines} == {"15090576"}
    assert all(ln.fmt == "material" and ln.venue is None for ln in lines)
    assert [ln.line for ln in lines if ln.qty is None] == []
    q = {ln.line: ln.qty for ln in lines}
    assert (q[350], q[390], q[400], q[360], q[570]) == (165, 104, 104, 65, 2)
    assert not [ln.line for ln in lines if re.search(r"invoice|transaction", ln.description, re.I)]
    whole = {ln.line: (ln.page, ln.model, ln.description) for ln in lines}
    assert whole[240] == (2, "P-CCS-LT Mk2", "P-CCS-LT PARADIGM CNTRL CTRL SRVR MK2 R6")
    assert whole[400] == (3, "1IFP-5", "1-GANG INSPIRE FACEPLATE - WHT")
    assert whole[524] == (4, "DIN8 ACCKIT", "DIN8 INSTALL KIT")
    assert whole[760][2] == "UP TO 58 DAYS, UP TO 12 TRIPS"
    assert whole[900] == (8, "ARCH PATCH", "FULLY POPULATED PATCH PANEL")
    # a carried item keeps its own page's box (the crop)
    assert by_ref(lines, 2, 240).bbox[3] < 720


def _iah_checks(res: bx.Result, rack_extra: set[int]):
    assert [(d.line.line, d.model, d.role, d.qty) for d in res.drafts] == IAH_DRAFTS
    assert all(d.level_id is None and d.level_basis == "project_pool" for d in res.drafts)
    rack = next(d for d in res.drafts if d.role == "equipment_rack")
    assert rack.model == "35U RACK" and res.stats()["racks"] == 1 and res.stats()["din_boxes"] == 3
    assert {a["source_ref"]["line"] for a in rack.accessories} == IAH_RACK | rack_extra
    assert all(a["role"] == "component" for a in rack.accessories)
    service = {e.line.line for e in res.excluded if e.reason == "service line"}
    assert service == IAH_SERVICE
    by_line = {d.line.line: d for d in res.drafts}
    # (b) the DIN boxes are the devices (T229, D328), `Equipment Rack`: each with its install
    # kit; the loose NSPS (560), its supply, the gateways and the opto on the order's first box
    # line, never on the kit (which brings its own DIN8) and no draft of their own
    assert not by_line[460].accessories and 560 not in by_line
    assert {by_line[n].category for n in (490, 510, 522)} == {"Equipment Rack"}
    assert [(a["model"], a["qty"]) for a in by_line[490].accessories] == [
        ("DIN28 ACCKIT", 4),
        ("PS-DIN48", 4),
        ("RSN-DMX4-DIN", 13),
        ("RSN-OPTO-8DIN", 4),
        ("P-NSPS-D", 6),
    ]
    assert [(a["model"], a["qty"]) for a in by_line[510].accessories] == [("DIN14#ACCKIT", 2)]
    assert [(a["model"], a["qty"]) for a in by_line[522].accessories] == [("DIN8 ACCKIT", 7)]
    assert [(a["model"], a["qty"]) for a in by_line[320].accessories] == [("SNBF-SHK", 4)]
    assert [(a["model"], a["qty"]) for a in by_line[390].accessories] == [("1IFP", 104)]
    return by_line


@needs_iah
def test_iah_drafts_without_the_library(iah):
    """(b), (c) on the built-in tables alone: the rack folds lines 120–310 and stops at the first
    device (350); DEBC-6, SNB16F and M-TS8 are devices of their own; service lines are excluded;
    later gear no library type names is excluded, not folded."""
    lines, _ = iah
    res = bx.build(lines, target())
    by_line = _iah_checks(res, set())
    assert (by_line[860].category, by_line[320].category) == ("Equipment", "Equipment")
    unknown = {e.line.line for e in res.excluded if e.reason == "not a lighting-control device"}
    assert unknown == {60, 480, 810, 830, 880, 890, 900, 910, 920, 990}
    assert {e.line.line for e in res.excluded if e.reason == "hardware kit"} == {170}


@needs_iah
def test_iah_drafts_with_the_library(iah):
    """With the catalogue's types, the rack gear after the fold (the Mosaic controller, the
    8-port gateways, the second patch panel, grommet panel and switch, the rack-mount kit) joins
    the order's one rack, as the riser draws it (D318); the DEBC keeps its type's category and
    role `other`."""
    lines, _ = iah
    res = bx.build(lines, target(library=IAH_CATALOGUE))
    by_line = _iah_checks(res, {830, 880, 890, 900, 910, 920})
    assert (by_line[860].role, by_line[860].category) == ("other", "Emergency Equipment")
    assert by_line[320].category == "Equipment Panels"
    unknown = {e.line.line for e in res.excluded if e.reason == "not a lighting-control device"}
    assert unknown == {60, 480, 810, 990}


def test_material_list_fold_rules():
    """T219 on synthetic lines: a Material List rack folds until its first device line; a later
    unknown line is excluded, a later `other` type joins the rack, an own-device model never
    folds; a submittal venue keeps folding everything (the Tower's racks, unchanged)."""

    def m(line, model, fmt="material"):
        ln = _item(line, model, venue=None)
        ln.fmt = fmt
        return ln

    lib = [bx.LibraryModel("MSCX50-VCC Mk3", "Equipment", role="other")]
    lines = [
        m(10, "35U RACK"),
        m(20, "MAP S1000R"),  # unknown, folding: a component
        m(30, "SNB16F"),  # own device inside the fold: a draft, the fold goes on
        m(40, "C1300-24P-4G"),  # still folding: a component
        m(50, "PI1002"),  # a device: the fold ends
        m(60, "WIDGET"),  # unknown after the fold: excluded
        m(70, "MSCX50-VCC Mk3"),  # a library `other` after the fold: the rack's
        m(80, "S-SUP_SERVICED"),  # a service line
        m(90, "VENUE"),
    ]
    res = bx.build(lines, bx.Target(levels={}, library=lib))
    assert [(d.line.line, d.model) for d in res.drafts] == [
        (10, "35U RACK"),
        (30, "SNB16F"),
        (50, "PI1002"),
    ]
    assert [a["source_ref"]["line"] for a in res.drafts[0].accessories] == [20, 40, 70]
    assert [(e.line.line, e.reason) for e in res.excluded] == [
        (60, "not a lighting-control device"),
        (80, "service line"),
        (90, "service line"),
    ]
    # the same lines in a submittal venue: everything after the rack that is no device folds
    sub = [m(ln.line, ln.model, fmt="submittal") for ln in lines]
    for ln in sub:
        ln.venue = "Level 1"
    res2 = bx.build(sub, target(library=lib))
    assert [d.model for d in res2.drafts] == ["35U RACK", "PI1002"]
    assert [a["source_ref"]["line"] for a in res2.drafts[0].accessories] == [
        20,
        30,
        40,
        60,
        70,
        80,
        90,
    ]


def test_material_qty_before_its_unit():
    """(a) the number before `EA` / `DA` wherever it starts; else the band's first word."""
    table = bx.Table(
        "material", 0, 500, 0, {"line": (15, 46), "material": (46, 325), "qty": (325, 490)}
    )

    def w(text, x):
        return ocr.Word(text=text, x0=x, top=0, x1=x + 10, bottom=8)

    part = w("7184A1411-5", 51)
    assert (
        bx._material_qty([w("350", 24), part, w("165.00", 323.9), w("EA", 361)], part, table, False)
        == 165
    )
    assert (
        bx._material_qty([w("570", 24), part, w("2.00", 333), w("DA", 360)], part, table, False)
        == 2
    )
    assert bx._material_qty([w("20", 24), part, w("7.00", 333)], part, table, False) == 7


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


def test_target_reads_accessory_only_types(session):
    """T126: the job's target carries each type's `accessory_only` and its optional accessories'
    models, so the extraction can tell an accessory line from a device."""
    project_id, _ = _project(session, ("01",))
    session.add_all(
        [
            LibraryType(
                id=uuid7(),
                project_id=None,
                model="P-TS7-E",
                category="Touchscreen",
                state="accepted",
                optional_accessories=[{"model": "P-LCD-SBB", "max_quantity": 1}, {"x": 1}],
            ),
            LibraryType(
                id=uuid7(), project_id=None, model="P-LCD-SBB", accessory_only=True, state="draft"
            ),
        ]
    )
    session.commit()
    t = bom.target_of(session, project_id)
    assert t.library_type("P-TS7-E").accessories == ("P-LCD-SBB",)
    assert t.accessory_type("P-LCD-SBB") is not None and t.accessory_type("P-TS7-E") is None


def _run(session, store, factory, project_id, data, name="BOM.pdf"):
    batch = bom.create_bom_batch(
        session,
        store,
        project_id=project_id,
        filename=name,
        data=data,
        user=upsert_user(session, "Landry"),
    )
    state = runner.run_batch(factory, store, batch.id, job=bom.import_bom)
    session.expire_all()
    batch = session.get(ImportBatch, batch.id)
    assert state == batch.job_state, batch.stats
    return batch


@needs_fixture
@needs_ocr
def test_bom_job_writes_drafts_as_ops(session, store, factory):
    project_id, levels = _project(session)
    # a vocab(model_map) row pair (D187): `P-DOC-C-SR` is a variant of `P-DOC-C-LR`
    canonical = Vocab(id=uuid7(), project_id=project_id, list="model_map", value="P-DOC-C-LR")
    variant = Vocab(
        id=uuid7(),
        project_id=project_id,
        list="model_map",
        value="P-DOC-C-SR",
        canonical_of_id=canonical.id,
    )
    session.add_all([canonical, variant])
    session.commit()

    batch = _run(session, store, factory, project_id, FIXTURE.read_bytes())
    assert batch.job_state == "done", batch.stats
    s = batch.stats
    assert s["lines"] == 258 and s["ocr_pages"] == [3] and s["pages"] == [1, 2, 3, 4, 5, 6]
    assert s["jobs"] == ["15076538", "15076539", "15084073", "15084074"]
    assert s["drafts"] == 108 and s["excluded"] == 17 and len(s["excluded_lines"]) == 17
    assert s["ops"] == 108
    rows = session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all()
    assert len(rows) == 108
    assert all(r.import_batch_id == batch.id and r.state == "proposed" for r in rows)
    # the vocab row pair mapped SR to LR; the BOM alone asks no SR / LR question (D326)
    b2_sensor = next(r for r in rows if r.source_ref["page"] == 4 and r.source_ref["line"] == 50)
    assert b2_sensor.model == "P-DOC-C-LR" and b2_sensor.model_raw == "P-DOC-C-SR-4"
    assert b2_sensor.candidates is None and b2_sensor.conflicts is None
    assert b2_sensor.level_id == levels["B2"].id and b2_sensor.source_ref["file"] == "BOM.pdf"
    rack = next(r for r in rows if r.source_ref["page"] == 1 and r.source_ref["line"] == 320)
    assert rack.level_id == levels["06M"].id and rack.category == "Equipment Panels"
    assert rack.role == "equipment_rack"
    assert rack.accessories[0]["role"] == "component"
    pooled = [r for r in rows if r.level_basis == "pooled_venue"]
    assert len(pooled) == 15 and all(r.level_id is None and r.confidence < 0.7 for r in pooled)
    # the ops an iPad pulls
    ops = session.scalars(
        select(Op).where(Op.project_id == project_id, Op.entity_kind == "draft_device")
    ).all()
    assert len(ops) == 108 and all(o.state == "applied" and o.kind == "create" for o in ops)
    assert all(
        o.change_type == "Master edit" and o.reason == "BOM extraction: BOM.pdf" for o in ops
    )
    assert all(o.user_id == upsert_user(session, "Landry").id for o in ops)
    json.dumps(ops[0].payload)
    # the same file again: skipped, nothing added
    again = _run(session, store, factory, project_id, FIXTURE.read_bytes())
    assert again.job_state == "skipped" and again.stats["earlier_batch"] == str(batch.id)
    assert session.scalar(
        select(DraftDevice.id).where(DraftDevice.project_id == project_id).limit(1)
    )
    assert (
        len(session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all())
        == 108
    )


@needs_fixture
def test_bom_job_fails_loudly_without_ocr(session, store, factory, monkeypatch):
    """A page with no text layer and no tesseract: the batch fails with the reason, nothing is
    written (CLAUDE.md §5: fail loudly, never half-import)."""
    monkeypatch.setattr(ocr, "available", lambda: False)
    project_id, _ = _project(session)
    batch = _run(session, store, factory, project_id, FIXTURE.read_bytes())
    assert batch.job_state == "failed"
    assert "page 3 has no text layer" in batch.stats["error"]
    assert "tesseract" in batch.stats["error"]
    assert (
        session.scalars(select(DraftDevice).where(DraftDevice.project_id == project_id)).all() == []
    )


def test_bad_uploads_are_refused(session, store):
    project_id, _ = _project(session)
    with pytest.raises(runner.ImportError_, match="not a PDF"):
        bom.create_bom_batch(
            session, store, project_id=project_id, filename="x.pdf", data=b"hello", user=None
        )
    with pytest.raises(runner.ImportError_, match="could not be read"):
        bom.create_bom_batch(
            session,
            store,
            project_id=project_id,
            filename="x.pdf",
            data=b"%PDF-1.4 junk",
            user=None,
        )
    with pytest.raises(runner.ImportError_, match="unknown project"):
        bom.create_bom_batch(
            session, store, project_id=uuid7(), filename="x.pdf", data=b"%PDF", user=None
        )


@needs_fixture
def test_imports_route_queues_a_bom_batch(client, session, store):
    project_id, _ = _project(session)
    r = client.post(
        "/imports",
        headers={**HDR, "X-Survey-User": "Landry"},
        data={"project_id": str(project_id), "kind": "bom"},
        files={"file": ("BOM.pdf", FIXTURE.read_bytes(), "application/pdf")},
    )
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["kind"] == "bom" and body["job_state"] == "queued"
    assert body["files"][0]["name"] == "BOM.pdf" and body["files"][0]["pages"] == 6
    assert "key" not in body["files"][0]
    assert client.get(f"/imports/{body['id']}", headers=HDR).json()["kind"] == "bom"
    bad = client.post(
        "/imports",
        headers={**HDR, "X-Survey-User": "Landry"},
        data={"project_id": str(project_id), "kind": "bom"},
        files={"file": ("x.pdf", b"not a pdf", "application/pdf")},
    )
    assert bad.status_code == 422
    missing = client.post(
        "/imports",
        headers={**HDR, "X-Survey-User": "Landry"},
        data={"project_id": str(uuid7()), "kind": "bom"},
        files={"file": ("BOM.pdf", b"%PDF-1.4 junk", "application/pdf")},
    )
    assert missing.status_code in (404, 422)
