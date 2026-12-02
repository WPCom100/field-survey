"""T222 (D325): the BOM's pool drawn down by the riser — `app.jobs.reconcile` on synthetic lines
and placements, no fixture needed. The IAH pair in both upload orders is in `test_riser.py`."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from test_bom import _project

from app.auth import upsert_user
from app.ids import uuid7
from app.jobs import bom
from app.jobs import reconcile as rc
from app.jobs import riser_extract as rx
from app.sync import SERVER_INSTALL_ID, OpIn, Push, jsonable

_line_no = iter(range(10, 10_000, 10))


def line(model: str, qty: int, raw: str | None = None, **kw) -> rc.Line:
    n = next(_line_no)
    return rc.Line(
        id=uuid7(),
        model=model,
        model_raw=raw or model,
        candidates=kw.pop("candidates", [model]),
        qty=qty,
        accessories=kw.pop("accessories", []),
        source_ref={"kind": "bom_line", "page": 1, "line": n, "level_code": None},
        conflicts=kw.pop("conflicts", []),
    )


def placed(model: str, qty: int, level: str | None = "01", **kw) -> rc.Placed:
    return rc.Placed(
        id=uuid7(),
        level_code=level,
        model=model,
        candidates=[model],
        qty=qty,
        accessories=kw.pop("accessories", []),
        source_ref={"kind": "riser_symbol", **kw.pop("ref", {})},
        conflicts=[],
    )


def acc(model: str, qty: int, role: str = "accessory") -> dict:
    return {"model": model, "qty": qty, "role": role}


def test_equal_counts_replace_the_line():
    """Equal: the line goes; each per-level draft carries the order (no `qty`: the order has no
    per-level count to offer as the draft's) and no flag."""
    ln = line("UFMP8", 5)
    ps = [placed("UFMP8", 3, "01"), placed("UFMP8", 2, "02")]
    out = rc.reconcile([ln], ps)
    assert ln.deleted == "Placed by the riser: 5 (levels 01, 02), ordered 5"
    assert all(p.source_ref["bom"] == {**rc._ref(ln), "ordered": 5, "placed": 5} for p in ps)
    assert all("qty" not in p.source_ref["bom"] for p in ps)
    assert all(not p.conflicts for p in ps) and not out.findings
    assert (out.drawn, out.only_on_bom, out.only_on_riser, out.remainders) == (2, [], [], [])


def test_more_on_the_riser_flags_the_drafts():
    """More than ordered: the line goes, every per-level draft of the model is flagged."""
    ln = line("PI1002", 4)
    ps = [placed("PI1002", 3, "01"), placed("PI1002", 2, None)]
    out = rc.reconcile([ln], ps)
    assert ln.deleted == "Placed by the riser: 5 (level 01; 2 with no level), ordered 4"
    assert all(p.conflicts == [rc.QTY] for p in ps)
    assert out.findings == [
        {"check": "pool_total", "model": "PI1002", "bom": 4, "riser": 5, "levels": ["01"]}
    ]


def test_fewer_on_the_riser_leaves_the_remainder():
    """Fewer: two lines of one model are one total (8 + 2); the first is drawn first, so the
    order keeps 3 on its two lines — "ordered, not on the riser" — each flagged; the drafts
    are not."""
    a, b = line("EBDK", 8), line("EBDK", 2)
    ps = [placed("EBDK", 4, "01"), placed("EBDK", 3, "02")]
    out = rc.reconcile([a, b], ps)
    assert (a.deleted, a.qty, b.deleted, b.qty) == (None, 1, None, 2)
    assert a.conflicts == b.conflicts == [rc.QTY]
    assert a.source_ref["riser"] == {
        "ordered": 10,
        "placed": 7,
        "remainder": 1,
        "levels": ["01", "02"],
    }
    assert all(not p.conflicts for p in ps)
    ref = ps[0].source_ref["bom"]
    assert (ref["draft_id"], ref["ordered"], ref["placed"]) == (str(a.id), 10, 7)
    assert ref["lines"] == [
        {"draft_id": str(a.id), "line": a.source_ref["line"], "qty": 8},
        {"draft_id": str(b.id), "line": b.source_ref["line"], "qty": 2},
    ]
    assert out.remainders == [
        {"model": "EBDK", "line": a.source_ref["line"], "remainder": 1},
        {"model": "EBDK", "line": b.source_ref["line"], "remainder": 2},
    ]
    assert out.findings[0]["remainder"] == 3
    # 9 of 10: the first line is covered and goes, the second keeps 1
    a, b = line("EBDK", 8), line("EBDK", 2)
    rc.reconcile([a, b], [placed("EBDK", 9)])
    assert (a.deleted is not None, b.deleted, b.qty) == (True, None, 1)


def test_models_apart_then_the_family():
    """SR and LR by their exact model (D325: four more SR, three fewer LR, never one family
    total); the family only for what is left on both sides; the NSPS kit apart from the loose
    NSPS."""
    sr, lr = line("P-DOC-C-SR", 4), line("P-DOC-C-LR", 3)
    ps = [placed("P-DOC-C-SR", 5), placed("P-DOC-C-LR", 2)]
    rc.reconcile([sr, lr], ps)
    assert sr.deleted and ps[0].conflicts == [rc.QTY]
    assert (lr.deleted, lr.qty, ps[1].conflicts) == (None, 1, [])
    # the riser draws only LR: the SR line meets it by family
    sr = line("P-DOC-C-SR", 4)
    lr_only = placed("P-DOC-C-LR", 4)
    out = rc.reconcile([sr], [lr_only])
    assert sr.deleted and lr_only.source_ref["bom"]["draft_id"] == str(sr.id)
    assert not out.only_on_bom and not out.only_on_riser
    # the kit and the loose NSPS: 2 kits ordered, 1 loose; the riser draws 2 + 1
    kit, loose = line("P-NSPS-D", 2, raw="P-NSPS-D-KIT"), line("P-NSPS-D", 1)
    k1, k2 = (placed("P-NSPS-D", 1, ref={"enclosure": "W/ENCLOSURE"}) for _ in range(2))
    lo = placed("P-NSPS-D", 1, ref={"enclosure": "DIN28-H WALL-MOUNTED"})
    rc.reconcile([kit, loose], [k1, k2, lo])
    assert kit.deleted and loose.deleted
    assert {k1.source_ref["bom"]["draft_id"], k2.source_ref["bom"]["draft_id"]} == {str(kit.id)}
    assert lo.source_ref["bom"]["draft_id"] == str(loose.id)
    assert not k1.conflicts and not lo.conflicts


def test_a_device_the_order_carries_as_an_accessory():
    """The riser's `DIN8` drafts meet the loose NSPS line's `DIN8` accessory (D320): counted
    against it, never a line of their own, never `source:riser_only`; the line is untouched by
    them."""
    nsps = line("P-NSPS-D", 1, accessories=[acc("DIN28", 1), acc("DIN8", 2), acc("DIN8 ACCKIT", 2)])
    ps = [
        placed("P-NSPS-D", 1, accessories=[acc("DIN28", 1)]),
        placed("DIN8", 1, "01", accessories=[acc("RSN-DMX4-DIN", 1)]),
        placed("DIN8", 1, "02", accessories=[acc("RSN-DMX4-DIN", 1)]),
    ]
    out = rc.reconcile([nsps], ps)
    assert nsps.deleted and all(p.matched for p in ps)
    din8 = ps[1].source_ref["bom"]
    assert (din8["accessory"], din8["ordered"], din8["placed"]) == ("DIN8", 2, 2)
    assert not out.findings and not out.only_on_riser  # DIN28 1 = 1, DIN8 2 = 2, no kit drawn
    # one DIN8 short on the riser: the drafts are flagged, the count is a finding
    nsps = line("P-NSPS-D", 1, accessories=[acc("DIN8", 3)])
    one = placed("DIN8", 1)
    out = rc.reconcile([nsps, line("UFMP4", 1)], [placed("P-NSPS-D", 1), one])
    assert one.conflicts == [rc.QTY]
    assert out.findings[0] == {
        "check": "pool_total",
        "model": "DIN8",
        "accessory_of": "P-NSPS-D",
        "bom": 3,
        "riser": 1,
        "levels": ["01"],
    }


def test_one_source_only_is_flagged_never_dropped():
    """A line nothing on the riser meets: `source:bom_only`, kept whole; a placement no line
    meets: `source:riser_only`. Both listed with their counts."""
    m, r = line("M-TS8", 2), placed("SNB16F", 4)
    out = rc.reconcile([m], [r])
    assert (m.deleted, m.qty, m.conflicts) == (None, 2, [rc.BOM_ONLY])
    assert r.conflicts == [rc.RISER_ONLY] and "bom" not in r.source_ref
    assert out.only_on_bom == [{"model": "M-TS8", "qty": 2, "line": m.source_ref["line"]}]
    assert out.only_on_riser == [{"model": "SNB16F", "qty": 4}]


def test_accessories_flag_but_never_keep_a_line():
    """Counts equal, accessories not: the line still goes (D325 — the count decides); option
    cards always compared, a faceplate against the devices that take one (stations and the
    switch-mount sensor), anything else only where the riser lists it at all."""
    erp = line("ERP48-FT-481P", 2, accessories=[acc("ERP-FT-LVD", 4), acc("ERP-RTO", 1)])
    sta = line("PI1002", 3, accessories=[acc("1IFP", 2)])
    sm = line("P-DOC-SM2", 1, accessories=[acc("1IFP", 1)])
    vdk = line("UFMP8", 1, accessories=[acc("ERM VDK", 1)])
    p1 = placed("ERP48-FT-481P", 1, accessories=[acc("ERP-FT-LVD", 2)])
    p2 = placed("ERP48-FT-481P", 1, accessories=[acc("ERP-FT-LVD", 2), acc("ERP-RTO", 1)])
    s = placed("PI1002", 3)
    w = placed("P-DOC-SM2", 1)
    u = placed("UFMP8", 1)
    out = rc.reconcile([erp, sta, sm, vdk], [p1, p2, s, w, u])
    assert all(x.deleted for x in (erp, sta, sm, vdk))
    # cards 4 + 1 on both sides; 3 faceplates for 4 devices that take one; the riser draws no VDK
    assert out.findings == [{"check": "accessories", "model": "1IFP", "bom": 3, "riser": 4}]
    assert s.conflicts == w.conflicts == [rc.ACCESSORIES]
    assert not p1.conflicts and not p2.conflicts and not u.conflicts
    # one RTO short on the riser: the panels that carry cards are flagged `cards:bom≠riser`
    erp = line("ERP48-FT-481P", 1, accessories=[acc("ERP-RTO", 1), acc("ERP-FT-LVD", 2)])
    p = placed("ERP48-FT-481P", 1, accessories=[acc("ERP-FT-LVD", 2)])
    out = rc.reconcile([erp], [p])
    assert erp.deleted and out.findings == [
        {"check": "accessories", "model": "ERP-RTO", "bom": 1, "riser": 0}
    ]
    assert p.conflicts == [rc.CARDS]


def test_what_is_in_the_pool():
    """Only a Material List line as the BOM wrote it is drawn down: never one a person touched
    or put in the pool (T143, the same `project_pool`), a venue's line (D10 stands for it) or one
    an earlier riser reconciled."""

    def bd(**kw) -> rx.BomDraft:
        base = dict(
            id=uuid7(),
            level_id=None,
            level_code=None,
            model="PI1002",
            candidates=[],
            qty=3,
            level_basis="project_pool",
            venue=None,
            accessories=[],
            source_ref={"kind": "bom_line"},
            conflicts=[],
            confidence=0.95,
            name=None,
        )
        return rx.BomDraft(**{**base, **kw})

    assert bd().in_pool()
    assert not bd(untouched=False).in_pool()
    assert not bd(level_basis="pooled_venue", venue="Level B2 - 12").in_pool()
    assert not bd(level_id=uuid7(), level_basis="venue").in_pool()
    assert not bd(source_ref={"kind": "bom_line", "riser": {"remainder": 1}}).in_pool()


def test_touched_by_person(session):
    """A draft an import wrote and nobody changed is untouched; one an iPad op set is not."""
    project_id, _ = _project(session, ("01",))
    me = upsert_user(session, "Landry")
    ids = [uuid7(), uuid7()]

    class Body:
        since = None

        def __init__(self, pid: uuid.UUID):
            self.project_id = pid

    def op(eid, install, kind, **kw) -> OpIn:
        return OpIn(
            op_id=uuid7(),
            project_id=project_id,
            user_id=me.id,
            install_id=install,
            client_ts=datetime.now(UTC),
            change_type="Master edit",
            entity_kind="draft_device",
            entity_id=eid,
            kind=kind,
            **kw,
        )

    row = {"project_id": project_id, "model": "PI1002", "qty": 3, "state": "proposed"}
    ops = [
        op(eid, SERVER_INSTALL_ID, "create", payload=jsonable({"id": eid, **row})) for eid in ids
    ]
    push = Push(session, Body(project_id), trusted=True)
    push.run(ops)
    ipad = uuid7()
    Push(session, Body(project_id)).run(
        [op(ids[1], ipad, "set", field="qty", was=3, now=2, base_op_id=ops[1].op_id)]
    )
    session.commit()
    assert bom.touched_by_person(session, ids) == {ids[1]}
    assert bom.touched_by_person(session, []) == set()


def test_sr_or_lr_only_where_the_sources_disagree():
    """D326 (amends D28): the printed range stands; an order line of one range met through the
    family by riser drafts of the other becomes a choice on both, with the two models."""
    same, placed_same = line("P-DOC-C-SR", 2), placed("P-DOC-C-SR", 2)
    rc.reconcile([same], [placed_same])
    assert placed_same.conflicts == [] and placed_same.candidates == ["P-DOC-C-SR"]
    sr, lr = line("P-DOC-C-SR", 5), placed("P-DOC-C-LR", 3)
    rc.reconcile([sr], [lr])
    assert lr.conflicts == ["model:SR/LR"] and lr.candidates == ["P-DOC-C-LR", "P-DOC-C-SR"]
    assert sr.conflicts == ["model:SR/LR", "qty:bom≠riser"]  # 2 left: "ordered, not on the riser"
    assert sr.candidates == ["P-DOC-C-SR", "P-DOC-C-LR"] and sr.qty == 2
