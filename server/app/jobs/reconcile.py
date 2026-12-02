"""The BOM and the riser as one set of drafts (T222, D317 (4), D325): an order with no floor on
it — a Material List's lines, `level_basis` `project_pool` — drawn down by the riser's
placements, whichever file came first.

    riser after the BOM: `riser_extract._Build.run_devices` → reconcile(the pool, its new drafts)
    BOM after the riser: `bom.import_bom`                 → reconcile(its new lines, the riser's)

One function, so both upload orders give the same drafts. What it does (D325):

- **Matching.** A line and a placement meet by their exact model (`P-DOC-C-SR` and `P-DOC-C-LR`
  apart), the NSPS kit (`P-NSPS-D-KIT` ↔ `P-NSPS-DIN W/ENCLOSURE`) apart from the loose NSPS; the
  model family (`riser_extract.model_key`: SR / LR, the NSPS) only for what is left on both
  sides; then a placement whose model is an accessory on a line (the riser's `DIN8` drafts ↔ the
  loose NSPS line's `DIN8` ×7, D320). Two lines of one model (`EBDK` 8 + 2) are one total.
- **The remainder rule.** Equal: the lines go. The riser places more: the lines go and the
  per-level drafts are flagged `qty:bom≠riser`. Fewer: the order keeps only the remainder
  ("ordered, not on the riser"), on its last lines, flagged `qty:bom≠riser`.
- **Accessories** (option cards, faceplates = the devices that take one, the DIN parts) are
  counted over the whole order against every matched placement; a difference flags the
  placements that carry the accessory and is a finding — it never keeps a line (the count does).
- **One source only.** A line nothing on the riser meets is flagged `source:bom_only`; a placement
  no line meets `source:riser_only`. Neither is dropped.

A venue the BOM names (the Tower's submittal: `Level B2 - 12`, `FLOOR 6`) is not this module's:
D10 / D28 stand for it in `riser_extract` (`merge`, `pooled_for`, `settle_pooled`).
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from app.jobs import bom_extract as bx

KIT = " KIT"
"""The NSPS kit's match key suffix: the order's `P-NSPS-D-KIT`, the riser's `… W/ENCLOSURE`."""

FACEPLATE_RE = re.compile(r"^1IFP|^EPS\d+-FP")
"""A faceplate on the order: one per device that takes one (its `ACCESSORY_PARENT`), never drawn."""

OPTION_CARD_RE = re.compile(r"^ERP-(?:FT-LVD|RTO)$")

QTY = "qty:bom≠riser"
CARDS = "cards:bom≠riser"
ACCESSORIES = "accessories:bom≠riser"
RISER_ONLY = "source:riser_only"
BOM_ONLY = "source:bom_only"


@dataclass
class Line:
    """An order line in the pool, as the reconcile reads and changes it."""

    id: Any
    model: str
    model_raw: str
    candidates: list[str]
    qty: int
    accessories: list[dict[str, Any]]
    source_ref: dict[str, Any]
    conflicts: list[str]
    deleted: str | None = None  # the reason, when the line goes


@dataclass
class Placed:
    """A riser draft (one symbol, its level or none), as the reconcile reads and changes it."""

    id: Any
    level_code: str | None
    model: str
    candidates: list[str]
    qty: int
    accessories: list[dict[str, Any]]
    source_ref: dict[str, Any]
    conflicts: list[str]
    matched: bool = False


@dataclass
class Outcome:
    findings: list[dict[str, Any]] = field(default_factory=list)
    drawn: int = 0  # placements that drew a line down
    only_on_bom: list[dict[str, Any]] = field(default_factory=list)
    only_on_riser: list[dict[str, Any]] = field(default_factory=list)
    remainders: list[dict[str, Any]] = field(default_factory=list)

    def stats(self) -> dict[str, Any]:
        return {
            "pool_drawn": self.drawn,
            "pool_remainders": self.remainders,
            "only_on_bom": self.only_on_bom,
            "only_on_riser": self.only_on_riser,
        }


def line_key(ln: Line) -> str:
    k = bx._key(ln.model)
    if k.startswith("P-NSPS") and ln.model_raw.upper().rstrip().endswith("-KIT"):
        return "P-NSPS-D" + KIT
    return k


def placed_key(p: Placed) -> str:
    k = bx._key(p.model)
    if k.startswith("P-NSPS") and p.source_ref.get("enclosure") == "W/ENCLOSURE":
        return "P-NSPS-D" + KIT
    return k


def family(key: str) -> str:
    from app.jobs.riser_extract import model_key  # the riser's families, one definition

    return key if key.endswith(KIT) else model_key(key)


def _order(ln: Line) -> tuple[int, int]:
    return (int(ln.source_ref.get("page") or 0), int(ln.source_ref.get("line") or 0))


def _levels(placed: list[Placed]) -> list[str]:
    """The levels the placements are on; `LOCATION TBD` ones (no level, D317 (3)) are not listed."""
    from app.jobs.riser_extract import level_order_key

    return sorted({p.level_code for p in placed if p.level_code}, key=level_order_key)


def _where(placed: list[Placed]) -> str:
    """`levels 01, 02; 2 with no level`: where the riser placed them, for a deletion's reason."""
    levels = _levels(placed)
    loose = sum(p.qty for p in placed if not p.level_code)
    out = [f"level{'s' if len(levels) > 1 else ''} {', '.join(levels)}"] if levels else []
    if loose:
        out.append(f"{loose} with no level")
    return "; ".join(out)


def reconcile(lines: list[Line], placed: list[Placed]) -> Outcome:
    """Draw the pool's lines down by the riser's placements (D325); changes both in place."""
    out = Outcome()
    lines = sorted(lines, key=_order)
    groups: list[tuple[list[Line], list[Placed]]] = []
    used: set[Any] = set()  # line ids in a group

    # exact model (the kit apart), then the family for what is left on both sides
    for exact in (True, False):
        by_l: dict[str, list[Line]] = defaultdict(list)
        for ln in lines:
            if ln.id in used:
                continue
            keys = {line_key(ln)} if exact else {family(line_key(ln))}
            if not exact:
                keys |= {family(bx._key(c)) for c in ln.candidates}
            for k in sorted(keys):
                by_l[k].append(ln)
        by_p: dict[str, list[Placed]] = defaultdict(list)
        for p in placed:
            if not p.matched:
                by_p[placed_key(p) if exact else family(placed_key(p))].append(p)
        for k, ps in by_p.items():
            ls = [ln for ln in by_l.get(k, []) if ln.id not in used]
            if not ls:
                continue
            for p in ps:
                p.matched = True
            used |= {ln.id for ln in ls}
            groups.append((ls, ps))

    for ls, ps in sorted(groups, key=lambda g: _order(g[0][0])):  # by the order's line
        draw(ls, ps, out)
        ranges(ls, ps)

    # a placement whose model is an accessory on a line: the riser's DIN8 ↔ the order's DIN8
    acc_lines: dict[str, list[tuple[Line, int]]] = defaultdict(list)
    for ln in lines:
        for a in ln.accessories:
            if a.get("role", "accessory") == "accessory" and a.get("model"):
                acc_lines[bx._key(str(a["model"]))].append((ln, int(a.get("qty") or 0)))
    as_accessory: list[Placed] = []
    by_acc: dict[str, list[Placed]] = defaultdict(list)
    for p in placed:
        if not p.matched and bx._key(p.model) in acc_lines:
            by_acc[bx._key(p.model)].append(p)
    for k, ps in by_acc.items():
        ordered = sum(q for _, q in acc_lines[k])
        n = sum(p.qty for p in ps)
        first = acc_lines[k][0][0]
        for p in ps:
            p.matched = True
            p.source_ref["bom"] = {
                **_ref(first),
                "accessory": ps[0].model,
                "ordered": ordered,
                "placed": n,
            }
            if n != ordered:
                p.conflicts.append(QTY)
        as_accessory.extend(ps)
        out.drawn += len(ps)
        if n != ordered:
            out.findings.append(
                {
                    "check": "pool_total",
                    "model": ps[0].model,
                    "accessory_of": first.model,
                    "bom": ordered,
                    "riser": n,
                    "levels": _levels(ps),
                }
            )

    matched_lines = [ln for g in groups for ln in g[0]]
    matched = [p for g in groups for p in g[1]] + as_accessory
    accessories(matched_lines, matched, out)

    for ln in lines:
        if ln.id not in used:
            ln.conflicts.append(BOM_ONLY)
            out.only_on_bom.append(
                {"model": ln.model, "qty": ln.qty, "line": ln.source_ref.get("line")}
            )
    riser_only: dict[str, int] = defaultdict(int)
    for p in placed:
        if not p.matched:
            p.conflicts.append(RISER_ONLY)
            riser_only[p.model] += p.qty
    out.only_on_riser = [{"model": m, "qty": q} for m, q in sorted(riser_only.items())]
    for x in [*lines, *placed]:
        x.conflicts = sorted(set(x.conflicts))
    return out


def ranges(ls: list[Line], ps: list[Placed]) -> None:
    """The order says one range, the riser the other (`P-DOC-C-SR` met by `P-DOC-C-LR` through the
    family): both become a choice — `model:SR/LR` with the two models as candidates (D326). Lines
    and drafts that print the same range never ask."""
    for p in ps:
        other = next((ln.model for ln in ls if bx.range_differs(p.model, ln.model)), None)
        if other:
            p.conflicts.append(bx.SR_LR)
            p.candidates = [p.model, other]
    for ln in ls:
        other = next((p.model for p in ps if bx.range_differs(ln.model, p.model)), None)
        if other:
            ln.conflicts.append(bx.SR_LR)
            ln.candidates = [ln.model, other]


def _ref(ln: Line) -> dict[str, Any]:
    return {
        "draft_id": str(ln.id),
        "page": ln.source_ref.get("page"),
        "line": ln.source_ref.get("line"),
        "venue": None,
    }


def draw(ls: list[Line], ps: list[Placed], out: Outcome) -> None:
    """One model's lines and placements: the remainder rule (D325)."""
    ordered = sum(ln.qty for ln in ls)
    n = sum(p.qty for p in ps)
    levels = _levels(ps)
    ref = {**_ref(ls[0]), "ordered": ordered, "placed": n}
    if len(ls) > 1:
        ref["lines"] = [
            {"draft_id": str(ln.id), "line": ln.source_ref.get("line"), "qty": ln.qty} for ln in ls
        ]
    for p in ps:
        # no `qty` here: the order has no per-level count to offer as the draft's (D325)
        p.source_ref["bom"] = dict(ref)
        if n > ordered:
            p.conflicts.append(QTY)
    out.drawn += len(ps)
    finding = {
        "check": "pool_total",
        "model": ps[0].model if len({p.model for p in ps}) == 1 else ls[0].model,
        "bom": ordered,
        "riser": n,
        "levels": levels,
    }
    left = n
    for ln in ls:
        take = min(left, ln.qty)
        left -= take
        if take == ln.qty:
            ln.deleted = f"Placed by the riser: {n} ({_where(ps)}), ordered {ordered}"
            continue
        # fewer than ordered: this line keeps what the riser did not place
        remainder = ln.qty - take
        ln.qty = remainder
        ln.conflicts.append(QTY)
        ln.source_ref["riser"] = {
            "ordered": ordered,
            "placed": n,
            "remainder": remainder,
            "levels": levels,
        }
        out.remainders.append(
            {"model": ln.model, "line": ln.source_ref.get("line"), "remainder": remainder}
        )
    if n != ordered:
        out.findings.append(finding if n > ordered else {**finding, "remainder": ordered - n})


def accessories(ls: list[Line], ps: list[Placed], out: Outcome) -> None:
    """The order's accessories against the matched placements, over the whole order: option
    cards always; a faceplate against the devices that take one; any other accessory only where
    the riser lists it at all (it draws no install kit, no backbox)."""
    bom: dict[str, int] = defaultdict(int)
    names: dict[str, str] = {}
    for ln in ls:
        for a in ln.accessories:
            if a.get("role", "accessory") != "accessory" or not a.get("model"):
                continue
            k = bx._key(str(a["model"]))
            bom[k] += int(a.get("qty") or 0)
            names.setdefault(k, str(a["model"]))
    riser: dict[str, int] = defaultdict(int)
    carriers: dict[str, list[Placed]] = defaultdict(list)
    for p in ps:
        for a in p.accessories:
            if a.get("role", "accessory") == "accessory" and a.get("model"):
                k = bx._key(str(a["model"]))
                riser[k] += int(a.get("qty") or 0)
                carriers[k].append(p)
    # a device the order carries as an accessory (the DIN8) was counted as one: `pool_total`
    drawn = {bx._key(p.model) for p in ps if "accessory" in (p.source_ref.get("bom") or {})}
    for k, want in sorted(bom.items()):
        model = names[k]
        if k in drawn:
            continue
        parent = bx.accessory_parent(model)
        takers = [p for p in ps if parent is not None and parent.match(p.model)]
        if FACEPLATE_RE.match(model):
            have, flagged, conflict = sum(p.qty for p in takers), takers, ACCESSORIES
        elif OPTION_CARD_RE.match(model):
            have, flagged, conflict = riser.get(k, 0), takers, CARDS  # the panels
        elif riser.get(k):
            have, flagged, conflict = riser[k], carriers[k], ACCESSORIES
        else:
            continue  # the riser draws none of it anywhere: nothing to count against
        if have == want:
            continue
        out.findings.append({"check": "accessories", "model": model, "bom": want, "riser": have})
        for p in flagged:
            p.conflicts.append(conflict)
