"""Riser grid layout (T220, D317): a riser drawn as a **grid of cells**, one per level and area,
instead of a column of level bands — the second layout `riser_extract.analyse` reads, tried first
and found only where the sheet draws it (the Tower's riser has no dashed rule at all).

What the drawing is (`fixtures/IAH_riser.pdf`, IAH Terminal B): the cell borders are **dashed
rules** — chains of short collinear dashes in the vector layer, the row rules across the sheet,
the column rules down through some of the rows only. A cell is named by a label printed inside it
at its own size, `<NAME> LVL - AREA <nn>` (`CONCOURSE LVL - AREA 45`): the name is the floor, the
area a part of it. A label wraps onto two rows in a narrow cell and two labels can share a row.

Each cell is a `riser_extract.Band` of kind `cell`, so devices, bubbles and crops are kept per
cell exactly as they are per band. What stands in the rows' height but outside every cell is the
sheet's `margin` band (the `LOCATION TBD` devices drawn left of the grid).

Levels are never built in (D317 (1)): `name_levels` reads each cell's name through the project's
`vocab(level_alias)` (`TICKETING` → `01`), and a cell with no label — or with a label that does not
say its level (`PARKING LVL - AREA 66` in the `PARKING L4` row) — takes its **row's** level when
every labelled cell of the row agrees. The area is not a field anywhere (D317 (2)): the cell's
label stays in `source_ref.cell`. A device printed with `LOCATION TBD`, or outside every cell,
keeps no level (D317 (3)).

Devices are read from the text layer alone, symbol by symbol (`cell_devices`): the labels here are
3 pt text packed close, so rows and runs are grouped by the text's own size (`labels_of`), not by
the band layout's fixed gaps. The grid's wires are `riser_grid_wires`' (T221).

Pure functions, as `riser_extract`: no database, no network.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.jobs import bom_extract as bx
from app.jobs import riser_extract as rx

# ----------------------------------------------------------------- constants

DASH_MIN_PT = 3.0
DASH_MAX_PT = 10.0
"""A border dash: 7.4–7.8 pt on the IAH sheets, the one at a rule's end shorter (3.8–6.1)."""

DASH_GAP_MIN_PT = 1.0
DASH_GAP_MAX_PT = 8.0
"""The blank between two dashes of one rule (3.7–3.9 pt)."""

RULE_MIN_DASHES = 25
"""A rule is a chain of at least this many dashes (the shortest border on the file, the two
between `AREA 57` and `AREA 58`, has 28; the hidden-line patterns inside symbols have 10–22 dashes
of 4.4 pt)."""

RULE_LINE_TOL_PT = 0.4
"""Dashes of one rule lie on one line within this."""

MIN_ROW_RULES = 2
MIN_COLUMN_RULES = 2
"""A grid has at least two rules each way; fewer is a dashed detail, not a layout."""

ROW_MIN_PT = 40.0
"""The least height of a row — and how far the column rules must run past the last row rule for
their end to close one more row (sheet 2's bottom row has no rule under it)."""

CELL_MIN_PT = 20.0
"""The least width of a cell: a column rule this close to the row's end is that end."""

SPAN_TOL_PT = 12.0
"""A column rule spans a row when it reaches within this of both its rules (one starts 6 pt
under the row's top rule)."""

LABEL_MIN_SIZE = 5.0
"""Nothing smaller is a cell label (the symbols' text is 2–4 pt)."""

LABEL_SIZE_SHARE = 0.9
"""Cell labels are the largest `… LVL - AREA nn` texts of the sheet (8.3–8.7 pt); the same words
at 6.2–6.5 pt are the Unison references (`TO P-NSPS-DIN CONCOURSE LVL - AREA 45`), T221's."""

SYMBOL_SIZE_SHARE = 0.6
SYMBOL_MAX_SIZE = 5.0
"""Symbol text is under this share of the cell label's size (2.0–3.8 pt against 8.3–8.7); with no
label on the sheet, under `SYMBOL_MAX_SIZE`."""

ROW_TOL = 0.25
"""Words whose centres agree within this share of their size are one row of text."""

RUN_GAP = 1.5
"""A gap wider than this many sizes ends a label (a word space is 0.3; two labels on one row
stand 4 sizes apart)."""

BLOCK_GAP_PT = 4.0
"""Lines of one symbol's text block follow each other within this (0.6 pt between lines, 2.3 pt
between an enclosure's size line and its first component)."""

RACK_BLOCK_GAP = 0.45
"""Inside the rack, lines closer than this share of their size are one item and its description
(`UNISON ERn4-RM` / `ARCHITECTURAL CONTROL UNIT`); each module's text stands further apart."""

RACK_HALF_PT = 20.0
RACK_MAX_PT = 320.0
"""The rack's text column: every item is centred under the title, so this far either side of it
(the wire bubbles on the rack's edges stand 40 pt out), this far below it."""

CARD_REACH_PT = 40.0
QTY_REACH_PT = 70.0
QTY_SIDE_PT = 20.0
ROOM_REACH_PT = 170.0
ROOM_SIDE_PT = 60.0
TBD_REACH_PT = 60.0
TBD_SIDE_PT = 40.0
"""How far under a symbol's label its option cards, `QTY:` callout, room and `LOCATION TBD` are
looked for, and how far to the side (a 48-relay cabinet prints its room 131 pt under its tag; an
EBDK's room stands 18 pt left of its label, its neighbour panel's 48 pt away)."""

CELL_LABEL_RE = re.compile(
    r"^(?P<name>.+?)\s+(?:LVL|LEVEL)\.?\s*-?\s*AREA\s+(?P<area>[A-Z0-9]+)$", re.IGNORECASE
)
RELAY_RE = re.compile(r"^ECHO\s+(ERP[-A-Z0-9]*-\d{3}P)$")
FOUNDRY_MODEL_RE = re.compile(r"^UFMP\d+$")
FIXTURE_TAG_RE = re.compile(r"^[A-Z]\d+(?:\.\d+)?(?:\s*[-,]\s*[A-Z]?\d+(?:\.\d+)?)*$")
"""The fixture tag above a Foundry panel: `A2`, `A4-A11`, `A4.5,A9.5,A12`, `B5-B6,B8`."""
PANEL_TAG_RE = re.compile(r"^(?=.*\d)[A-Z0-9][-A-Z0-9./]{1,19}$")
"""A relay panel's tag, whatever its form: `H2NB1-RP1`, `HN5A-RP1`, `H1NB2`."""
DIN_RE = re.compile(r"^DIN\s?(\d+)(?:-[A-Z])?\s+WALL-MOUNTED$")
RACK_RE = re.compile(r"^EQUIPMENT RACK(?:\s*-\s*(\d+)\s*U)?$")
SNB_RE = re.compile(r"^(SNB\d+F)\b")
DEBC_RE = re.compile(r"^(DEBC-\d+)$")
QTY_RE = re.compile(r"^QTY:?\s*(\d+)$")
COMPONENT_RE = re.compile(r"^(\d+)\s+-\s+(.+)$")
ROOM_RE = re.compile(r"^(?:[A-Z][A-Z.]*\s+(?:RM\.?|ROOM)\s+)?[A-Z0-9]+(?:\.[A-Z0-9]+)+$")
"""A room printed with a symbol: `ELEC. RM B.P200.39`, `UPS ROOM B.P700.06`, `B.P250.40`."""
TBD_RE = re.compile(r"^LOCATION\s+TBD$")
FEED_NOTE_RE = re.compile(r"^1\s*Ø|WIRE\s*\+\s*GND|^\(NOT BY")
"""The power note under an enclosure: where the rack's own text ends."""

CARD_MODELS: dict[str, str] = {"ERP-FT-RTO": "ERP-RTO"}
"""An option card's spelling on this riser → the order's (`2 - ERP-FT LVD` reads `ERP-FT-LVD`
once its space is a hyphen)."""

OTHER_CATEGORY = "Equipment"
"""The category of a symbol of role `other` that no table names: `Equipment` names no role
(D201), as T219's `MODEL_CATEGORY`."""


def is_din(d: rx.Device) -> bool:
    """A DIN enclosure drafted as the device (`DIN 28 WALL-MOUNTED`, T229), never the
    equipment rack itself nor an NSPS in a box of its own."""
    if d.role != bx.ROLE_RACK:
        return False
    return re.sub(r"\s+", "", str(d.ref.get("enclosure") or "")).upper().startswith("DIN")


BRANDS = ("PARADIGM", "UNISON", "MOSAIC")
"""The words a symbol label puts before or after its model."""

# ------------------------------------------------------------------- types


@dataclass(frozen=True)
class Rule:
    """A dashed border: where it runs (`pos`: y of a row rule, x of a column rule) and its
    extent along itself."""

    pos: float
    lo: float
    hi: float


@dataclass(frozen=True)
class Label:
    """One printed label: the words of a run on one row."""

    toks: tuple[rx.Tok, ...]

    @property
    def text(self) -> str:
        return " ".join(t.text for t in self.toks)

    @property
    def upper(self) -> str:
        return self.text.upper()

    @property
    def size(self) -> float:
        return self.toks[0].size

    @property
    def x0(self) -> float:
        return min(t.x0 for t in self.toks)

    @property
    def x1(self) -> float:
        return max(t.x1 for t in self.toks)

    @property
    def top(self) -> float:
        return min(t.top for t in self.toks)

    @property
    def bottom(self) -> float:
        return max(t.bottom for t in self.toks)

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def cy(self) -> float:
        return (self.top + self.bottom) / 2


@dataclass
class Grid:
    """One sheet's grid: its rows, every cell, the margin, and what the reading reports."""

    page: int
    rows: list[tuple[float, float]]  # (top, bottom) of each row, top to bottom
    cells: list[rx.Band]  # every cell, the empty ones too
    bands: list[rx.Band]  # the cells that hold something: the sheet's bands
    margin: rx.Band
    label_size: float | None
    symbol_max: float
    notes: list[dict[str, Any]] = field(default_factory=list)
    devices: dict[str, list[rx.Device]] = field(default_factory=dict)  # by band key
    syms: list[_Sym] = field(default_factory=list)  # every symbol with its labels (T221)
    wires: Any = None  # the sheet's `riser_grid_wires.Wires` once its wires are read (T221)

    @property
    def columns(self) -> int:
        return max((c.column for c in self.cells), default=-1) + 1


# ------------------------------------------------------------------- rules


def _chains(dashes: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Dashes on one line → the extents of each chain of `RULE_MIN_DASHES` or more."""
    out: list[tuple[float, float]] = []
    cur: list[tuple[float, float]] = []
    for d in sorted(dashes):
        if cur and abs(d[0] - cur[-1][0]) < 0.05 and abs(d[1] - cur[-1][1]) < 0.05:
            continue  # the same dash drawn twice
        if cur and DASH_GAP_MIN_PT <= d[0] - cur[-1][1] <= DASH_GAP_MAX_PT:
            cur.append(d)
            continue
        if len(cur) >= RULE_MIN_DASHES:
            out.append((cur[0][0], cur[-1][1]))
        cur = [d]
    if len(cur) >= RULE_MIN_DASHES:
        out.append((cur[0][0], cur[-1][1]))
    return out


def _rules(dashes: list[tuple[float, float, float]]) -> list[Rule]:
    """(line position, lo, hi) dashes → rules: the dashes of one line, chained."""
    dashes.sort()
    out: list[Rule] = []
    i = 0
    while i < len(dashes):
        j = i
        while j < len(dashes) and dashes[j][0] - dashes[i][0] <= RULE_LINE_TOL_PT:
            j += 1
        group = dashes[i:j]
        pos = sum(d[0] for d in group) / len(group)
        out.extend(Rule(pos, lo, hi) for lo, hi in _chains([(d[1], d[2]) for d in group]))
        i = j
    return out


def dashed_rules(segs: list[rx.Seg]) -> tuple[list[Rule], list[Rule]]:
    """The sheet's dashed rules, (row rules, column rules): chains of short collinear dashes with
    an even blank between them. A solid line, a wire or a symbol's hidden-line detail is none."""
    hs: list[tuple[float, float, float]] = []
    vs: list[tuple[float, float, float]] = []
    for (ax, ay), (bx_, by) in segs:
        w, h = abs(ax - bx_), abs(ay - by)
        if h < 0.3 and DASH_MIN_PT <= w <= DASH_MAX_PT:
            hs.append(((ay + by) / 2, min(ax, bx_), max(ax, bx_)))
        elif w < 0.3 and DASH_MIN_PT <= h <= DASH_MAX_PT:
            vs.append(((ax + bx_) / 2, min(ay, by), max(ay, by)))
    return _rules(hs), _rules(vs)


# -------------------------------------------------------------------- text


def labels_of(toks: list[rx.Tok]) -> list[Label]:
    """Words → labels, grouped by the text's own size: one row where the centres agree within
    `ROW_TOL` sizes, one label until a gap of `RUN_GAP` sizes. Reading order."""
    by_size: dict[float, list[rx.Tok]] = {}
    for t in toks:
        by_size.setdefault(round(t.size, 1), []).append(t)
    out: list[Label] = []
    for size, group in by_size.items():
        rows: list[list[rx.Tok]] = []
        for t in sorted(group, key=lambda t: (t.cy, t.x0)):
            if rows and abs(rows[-1][0].cy - t.cy) <= ROW_TOL * size:
                rows[-1].append(t)
            else:
                rows.append([t])
        for row in rows:
            row.sort(key=lambda t: t.x0)
            run = [row[0]]
            for t in row[1:]:
                if t.x0 - run[-1].x1 <= RUN_GAP * size:
                    run.append(t)
                else:
                    out.append(Label(tuple(run)))
                    run = [t]
            out.append(Label(tuple(run)))
    out.sort(key=lambda lb: (lb.top, lb.x0))
    return out


def _at(lb: Label) -> rx.Tok:
    """A label as one token, for `Band.contains`: it is in the cell its centre is in."""
    return rx.Tok(lb.text, lb.x0, lb.top, lb.x1, lb.bottom, lb.size)


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip().upper())


# ------------------------------------------------------------------- cells


def _cell_labels(labels: list[Label]) -> tuple[list[tuple[str, str, list[rx.Tok]]], float | None]:
    """The sheet's cell labels as (label text, level name, its words), and their size: the largest
    `<NAME> LVL - AREA <nn>` texts. Two labels on one row are told apart word by word; a label cut
    at `LVL -` takes the `AREA nn` printed right under it."""
    named = [lb for lb in labels if re.search(r"\b(?:LVL|LEVEL)\b", lb.upper)]
    if not named:
        return [], None
    size = max(lb.size for lb in named)
    sized = [lb for lb in labels if lb.size >= LABEL_SIZE_SHARE * size]
    out: list[tuple[str, str, list[rx.Tok]]] = []
    used: set[int] = set()
    for lb in sized:
        if id(lb) in used:
            continue
        pending: list[rx.Tok] = []
        for t in lb.toks:
            pending.append(t)
            text = _norm(" ".join(x.text for x in pending))
            if m := CELL_LABEL_RE.match(text):
                out.append((text, _norm(m["name"]), pending))
                pending = []
        if not pending or not re.search(r"\b(?:LVL|LEVEL)\b", " ".join(t.text for t in pending)):
            continue
        # cut at `LVL -`: the rest is the run right under it
        for nxt in sized:
            if id(nxt) in used or nxt is lb:
                continue
            under = 0 < nxt.top - pending[0].bottom <= 1.6 * size
            if under and abs(nxt.x0 - pending[0].x0) <= 2 * size:
                text = _norm(" ".join(t.text for t in [*pending, *nxt.toks]))
                if m := CELL_LABEL_RE.match(text):
                    out.append((text, _norm(m["name"]), [*pending, *nxt.toks]))
                    used.add(id(nxt))
                    break
    return out, size


def grid_of(
    page: int, words: list[rx.Tok], segs: list[rx.Seg], width: float, title_x: float | None
) -> Grid | None:
    """The sheet's grid, or None when it draws none (then the band layout is tried). Rows lie
    between consecutive row rules — and down to the column rules' end where no rule closes the
    last row; a row's cells lie between the column rules that span it, out to the row rules'
    ends. `page` is 1-based."""
    hs, vs = dashed_rules(segs)
    if len(hs) < MIN_ROW_RULES or len(vs) < MIN_COLUMN_RULES:
        return None
    ys: list[float] = []
    for y in sorted(r.pos for r in hs):
        if not ys or y - ys[-1] > 2:
            ys.append(y)
    v_lo, v_hi = min(r.lo for r in vs), max(r.hi for r in vs)
    if v_hi - ys[-1] >= ROW_MIN_PT:
        ys.append(v_hi)
    if ys[0] - v_lo >= ROW_MIN_PT:
        ys.insert(0, v_lo)
    cells: list[rx.Band] = []
    rows: list[tuple[float, float]] = []
    for y0, y1 in zip(ys, ys[1:], strict=False):
        if y1 - y0 < ROW_MIN_PT:
            continue
        edges = [r for r in hs if abs(r.pos - y0) <= 2 or abs(r.pos - y1) <= 2]
        spanning = sorted(
            r.pos for r in vs if r.lo <= y0 + SPAN_TOL_PT and r.hi >= y1 - SPAN_TOL_PT
        )
        xs = [r.lo for r in edges] + [r.hi for r in edges] + spanning
        if not xs:
            continue
        bounds = [min(xs)]
        for x in [*spanning, max(xs)]:
            if x - bounds[-1] >= CELL_MIN_PT:
                bounds.append(x)
        for ci, (a, b) in enumerate(zip(bounds, bounds[1:], strict=False)):
            cells.append(
                rx.Band(
                    page=page, column=ci, index=len(rows), top=y0, bottom=y1, x0=a, x1=b,
                    kind="cell",
                )
            )  # fmt: skip
        rows.append((y0, y1))
    if not cells:
        return None
    top, bottom = rows[0][0], rows[-1][1]
    inside = [w for w in words if top <= w.cy < bottom]
    found, size = _cell_labels(labels_of([w for w in inside if w.size >= LABEL_MIN_SIZE]))
    notes: list[dict[str, Any]] = []
    for text, name, toks in found:
        box = rx._bbox(toks)
        cell = next((c for c in cells if c.contains(_at(Label(tuple(toks))))), None)
        if cell is None:
            notes.append({"note": "label_outside_cells", "label": text, "bbox": box})
        elif cell.label is not None:
            notes.append(
                {"note": "second_label", "band": cell.key, "label": text, "kept": cell.label}
            )
        else:
            cell.label, cell.level_name = text, name
    margin = rx.Band(
        page=page, column=0, index=0, top=top, bottom=bottom, x0=0.0,
        x1=(title_x - 40) if title_x else width, kind="margin", holes=cells,
    )  # fmt: skip
    bands = [c for c in cells if c.label is not None or any(c.contains(w) for w in inside)]
    return Grid(
        page=page,
        rows=rows,
        cells=cells,
        bands=bands,
        margin=margin,
        label_size=size,
        symbol_max=SYMBOL_SIZE_SHARE * size if size else SYMBOL_MAX_SIZE,
        notes=notes,
    )


# ----------------------------------------------------------------- devices


@dataclass
class _Sym:
    """A symbol read so far: its device, the label its callouts are measured from, and whether
    it takes a `QTY:` callout."""

    device: rx.Device
    anchor: Label
    parts: list[Label]
    counted: bool

    @property
    def x0(self) -> float:
        return min(p.x0 for p in self.parts)

    @property
    def x1(self) -> float:
        return max(p.x1 for p in self.parts)


def _box(parts: list[Label], dx: float, dy: float) -> list[float]:
    return rx._grow(rx._bbox([t for p in parts for t in p.toks]), dx, dy)


def _components(lines: list[Label]) -> list[tuple[str, int]]:
    """`n - MODEL` lines → (model, n); a line that is none is skipped."""
    out = []
    for ln in lines:
        if m := COMPONENT_RE.match(ln.text):
            out.append((m.group(2).strip(), int(m.group(1))))
    return out


def _item_model(text: str) -> str:
    """A rack line's item: its model word when it prints one (`P-CCS CENTRAL CONTROL SERVER` →
    `P-CCS`, `UNISON ERn4-RM` → `ERn4-RM`, `CISCO C1300-28P` → `C1300-28P`), else the line."""
    for word in text.split():
        if word.upper() not in BRANDS and rx.MODEL_WORD_RE.match(word.upper()):
            return word
    return text


def _card(model: str) -> str:
    m = re.sub(r"\s+", "-", model.strip().upper())
    return CARD_MODELS.get(m, m)


def cell_devices(band: rx.Band, labels: list[Label]) -> tuple[list[_Sym], list[Label]]:
    """Every device symbol of one cell, from its labels: relay panels (the tag above `ECHO
    ERP-FT-nnnP`), Foundry panels, EBDK, the DIN enclosures and the rack with their component
    lines, the network box, `DEBC`, and every `PARADIGM` / `MOSAIC` symbol. Returns the symbols
    and the labels none of them took (their callouts are among those: `callouts`)."""
    g = rx._Groups(band)
    used: set[int] = set()
    syms: list[_Sym] = []

    def take(*parts: Label) -> None:
        used.update(id(p) for p in parts)

    def free(lb: Label) -> bool:
        return id(lb) not in used

    def add(
        anchor: Label, parts: list[Label], counted: bool, grow: tuple[float, float], **kw: Any
    ) -> rx.Device:
        d = g.add(label=kw.pop("label", anchor.text), bbox=_box(parts, *grow), **kw)
        if d.category is None:
            d.category = bx.model_category(d.model) or (
                OTHER_CATEGORY if d.role == bx.ROLE_OTHER else None
            )
        take(*parts)
        syms.append(_Sym(d, anchor, parts, counted))
        return d

    def under(a: Label, reach: float, side: float) -> list[Label]:
        """The free labels below `a`, in its column, top to bottom."""
        hits = [
            lb
            for lb in labels
            if free(lb) and 0 < lb.cy - a.cy <= reach and abs(lb.cx - a.cx) <= side
        ]
        return sorted(hits, key=lambda lb: lb.top)

    def block(a: Label, side: float) -> list[Label]:
        """The lines printed right under `a`, each within `BLOCK_GAP_PT` of the one before."""
        out: list[Label] = []
        last = a
        for lb in under(a, RACK_MAX_PT, side):
            if lb.top - last.bottom > BLOCK_GAP_PT:
                break
            out.append(lb)
            last = lb
        return out

    # the equipment rack: every item printed in it, top to bottom, down to its power note
    for lb in labels:
        m = RACK_RE.match(lb.upper)
        if not m or not free(lb):
            continue
        inside: list[Label] = []
        for x in under(lb, RACK_MAX_PT, RACK_HALF_PT):
            if FEED_NOTE_RE.search(x.upper):
                break
            if x.text not in rx.CODES:  # a wire bubble's letter is no item
                inside.append(x)
        room = next((x for x in inside if ROOM_RE.match(x.upper)), None)
        items: dict[str, int] = {}
        group: list[Label] = []

        def flush(group: list[Label], items: dict[str, int]) -> None:
            if not group:
                return
            comps = _components(group)
            if len(comps) == len(group):
                for model, n in comps:
                    items[model] = items.get(model, 0) + n
            else:
                model = _item_model(group[0].text)
                items[model] = items.get(model, 0) + 1

        for x in inside:
            if x is room:
                continue
            if group and x.top - group[-1].bottom > RACK_BLOCK_GAP * x.size:
                flush(group, items)
                group = []
            group.append(x)
        flush(group, items)
        units = m.group(1)
        d = add(
            lb, [lb, *inside], False, (20, 0),
            role=bx.ROLE_RACK,
            model_raw=f"{units}U RACK" if units else "ERN4-RM",
            name=f"Equipment Rack {units}U" if units else rx.RACK_NAME,
            qty=1,
            accessories=[{"model": k, "qty": v, "role": "component"} for k, v in items.items()],
        )  # fmt: skip
        d.bbox = _box([lb], 20, 0)
        if room is not None:
            d.room = room.text

    # relay panels: the tag printed right above `ECHO ERP-FT-nnnP`, the option cards under it
    for lb in labels:
        m = RELAY_RE.match(lb.upper)
        if not m or not free(lb):
            continue
        tag = next(
            (
                t
                for t in labels
                if free(t)
                and t is not lb
                and -0.5 <= lb.top - t.bottom <= lb.size
                and abs(t.cx - lb.cx) <= 12
                and PANEL_TAG_RE.match(t.upper)
            ),
            None,
        )
        cards = []
        lines = under(lb, CARD_REACH_PT, 12)
        for model, n in _components(lines):
            if model.upper().startswith(("ERP", "ERM")):
                cards.append({"model": _card(model), "qty": n, "role": "accessory"})
        parts = [p for p in (tag, lb) if p is not None]
        add(
            lb, parts, False, (30, 10),
            label=tag.text if tag else lb.text,
            role=bx.ROLE_RELAY,
            model_raw=m.group(1),
            name=tag.text if tag else None,
            qty=1,
            accessories=cards,
        )  # fmt: skip
        take(*[ln for ln in lines if COMPONENT_RE.match(ln.upper)])

    # Foundry panels: `FOUNDRY` over `UFMPn`, the fixture tag above them
    for lb in labels:
        if not free(lb) or lb.toks[0].text.upper() != "FOUNDRY":
            continue
        model = next((t.text for t in lb.toks[1:] if FOUNDRY_MODEL_RE.match(t.text.upper())), None)
        parts = [lb]
        if model is None:
            below = next(
                (x for x in under(lb, 2 * lb.size, 12) if FOUNDRY_MODEL_RE.match(x.upper)),
                None,
            )
            if below is None:
                continue
            model = below.text
            parts.append(below)
        tags = [
            t
            for t in labels
            if free(t)
            and 0 < lb.cy - t.cy <= 3 * lb.size
            and -30 <= t.cx - lb.cx <= 12
            and FIXTURE_TAG_RE.match(t.upper)
        ]
        tag = min(tags, key=lambda t: lb.cy - t.cy) if tags else None
        if tag is not None:
            parts.insert(0, tag)
        d = add(
            lb, parts, True, (10, 6),
            label=f"FOUNDRY {model}",
            role=bx.ROLE_FOUNDRY,
            model_raw=model,
            name=None,
            qty=None,
        )  # fmt: skip
        if tag is not None:
            d.ref["tag"] = tag.text

    # DIN enclosures (T229, D328): the box is the device — an `Equipment Rack`, named by its
    # size and the cell's area — and what its lines list (the NSPS, its PS-DIN48, gateways,
    # the opto) are its accessories, as the rack's components are
    # A box that lists nothing but an NSPS and its supply is that NSPS, as the kit is
    # (`bx.DIN_DEVICE_RE`: the same test the order's lines get).
    cell = CELL_LABEL_RE.match(band.label or "")
    for lb in labels:
        m = DIN_RE.match(lb.upper)
        if not m or not free(lb):
            continue
        lines = block(lb, 15)
        comps = _components(lines)
        enclosure = f"DIN{m.group(1)}"
        nsps = next((c for c in comps if c[0].upper().startswith("P-NSPS")), None)
        if nsps is not None and not any(bx.DIN_DEVICE_RE.match(k.upper()) for k, _ in comps):
            rest = [{"model": k, "qty": n, "role": "accessory"} for k, n in comps if (k, n) != nsps]
            d = add(
                lb, [lb, *lines], False, (10, 4),
                role=bx.ROLE_NSPS,
                model_raw=nsps[0],
                name=None,
                qty=nsps[1],
                accessories=[{"model": enclosure, "qty": 1, "role": "accessory"}, *rest],
            )  # fmt: skip
        else:
            d = add(
                lb, [lb, *lines], False, (10, 4),
                role=bx.ROLE_RACK,
                model_raw=enclosure,
                name=f"{enclosure} Area {cell['area'].upper()}" if cell else enclosure,
                qty=1,
                accessories=[
                    # `P-NSPS-DIN` in a DIN14 is the order's `P-NSPS-D`
                    {
                        "model": rx.riser_model(k) if k.upper().startswith("P-NSPS") else k,
                        "qty": n,
                        "role": "accessory",
                    }
                    for k, n in comps
                ],
            )  # fmt: skip
            d.category = bx.DIN_CATEGORY
        d.ref["enclosure"] = lb.text

    # the simple network box, with the line under its title (`MM FIBER KIT`)
    for lb in labels:
        m = SNB_RE.match(lb.upper)
        if not m or not free(lb):
            continue
        lines = block(lb, 15)
        add(
            lb, [lb, *lines], False, (10, 4),
            role=bx.model_role(m.group(1)) or bx.ROLE_OTHER,
            model_raw=m.group(1),
            name=None,
            qty=1,
            accessories=[{"model": ln.text, "qty": 1, "role": "component"} for ln in lines],
        )  # fmt: skip

    for lb in labels:
        if not free(lb):
            continue
        if lb.upper == "EBDK":
            add(lb, [lb], False, (30, 30), role=bx.ROLE_EBDK, model_raw="EBDK", name=None, qty=1)
        elif m := DEBC_RE.match(lb.upper):
            add(
                lb, [lb], True, (25, 4),
                role=bx.model_role(m.group(1)) or bx.ROLE_OTHER,
                model_raw=m.group(1),
                name=None,
                qty=None,
            )  # fmt: skip

    # `PARADIGM <model>` and its like, word by word: two labels can still share a run
    for lb in labels:
        if not free(lb):
            continue
        words = [t.text.upper() for t in lb.toks]
        claimed = False
        for i, w in enumerate(words):
            if w not in BRANDS:
                continue
            after = i + 1 < len(words) and rx.MODEL_WORD_RE.match(words[i + 1])
            before = i > 0 and rx.MODEL_WORD_RE.match(words[i - 1]) and words[i - 1] not in BRANDS
            if not after and not before:
                continue
            mi = i + 1 if after else i - 1
            raw = lb.toks[mi].text
            enclosure = after and i + 2 < len(words) and words[i + 2].startswith("W/ENCL")
            role = bx.model_role(rx.riser_model(raw)) or bx.model_role(raw) or bx.ROLE_OTHER
            toks = [lb.toks[k] for k in sorted({i, mi, *([i + 2] if enclosure else [])})]
            part = Label(tuple(toks))
            nsps = role == bx.ROLE_NSPS
            d = g.add(
                role=role,
                model_raw=raw,
                name=None,
                qty=1 if nsps or enclosure else None,
                label=part.text,
                bbox=_box([part], 25, 4),
            )
            if d.category is None:
                d.category = bx.model_category(d.model) or (
                    OTHER_CATEGORY if role == bx.ROLE_OTHER else None
                )
            if enclosure:
                d.ref["enclosure"] = "W/ENCLOSURE"
            syms.append(_Sym(d, part, [part], not (nsps or enclosure)))
            claimed = True
        if claimed:
            take(lb)

    return syms, [lb for lb in labels if free(lb)]


def callouts(
    syms: list[_Sym], labels: list[tuple[rx.Band, Label]], notes: list[dict[str, Any]]
) -> None:
    """Each `QTY:` callout, room and `LOCATION TBD` of the sheet on the one symbol it is printed
    under — over the whole sheet, since a callout can stand across a cell's border from its
    symbol (the `LOCATION TBD` under an EBDK drawn on the grid's edge). A `QTY:` no symbol
    claims is reported."""
    # each `QTY:` on one symbol, nearest first
    pairs: list[tuple[float, int, int]] = []
    qtys = [(band, lb, int(m.group(1))) for band, lb in labels if (m := QTY_RE.match(lb.upper))]
    for qi, (_, q, _) in enumerate(qtys):
        for si, s in enumerate(syms):
            dy = q.cy - s.anchor.cy
            side = max(s.x0 - q.cx, 0.0, q.cx - s.x1)
            if s.counted and 0 < dy <= QTY_REACH_PT and side <= QTY_SIDE_PT:
                pairs.append((side + 0.3 * dy, qi, si))
    got_q: set[int] = set()
    got_s: set[int] = set()
    for _, qi, si in sorted(pairs):
        if qi in got_q or si in got_s:
            continue
        got_q.add(qi)
        got_s.add(si)
        _, q, n = qtys[qi]
        d = syms[si].device
        d.qty, d.qty_source = n, "qty"
        d.bbox = [d.bbox[0], d.bbox[1], d.bbox[2], round(max(q.bottom - d.bbox[1], d.bbox[3]), 1)]
    for qi, (band, q, _) in enumerate(qtys):
        if qi not in got_q:
            notes.append(
                {"note": "qty_unclaimed", "band": band.key, "text": q.text, "bbox": _box([q], 0, 0)}
            )

    # rooms and `LOCATION TBD`: one each on the symbol it is printed under, nearest by column
    # first — a room under a touchscreen is the touchscreen's, the next one down the enclosure's
    def pair(pattern: re.Pattern[str], reach: float, side: float, among: list[_Sym]) -> list:
        found: list[tuple[float, int, int]] = []
        marks = [lb for _, lb in labels if pattern.match(lb.upper)]
        for li, lb in enumerate(marks):
            for si, s in enumerate(among):
                dy, dx = lb.cy - s.anchor.cy, abs(lb.cx - s.anchor.cx)
                if 0 < dy <= reach and dx <= side:
                    found.append((dx + 0.2 * dy, li, si))
        out, got_l, got_s = [], set(), set()
        for _, li, si in sorted(found):
            if li not in got_l and si not in got_s:
                got_l.add(li)
                got_s.add(si)
                out.append((marks[li], among[si]))
        return out

    # a room is printed in an enclosure or under a screen, never with a station or a sensor
    roomed = [s for s in syms if s.device.role not in (bx.ROLE_STATION, bx.ROLE_SENSOR)]
    for lb, s in pair(ROOM_RE, ROOM_REACH_PT, ROOM_SIDE_PT, roomed):
        s.device.room = lb.text
    for lb, s in pair(TBD_RE, TBD_REACH_PT, TBD_SIDE_PT, syms):
        s.device.location = _norm(lb.text)


def read_devices(grid: Grid, words: list[rx.Tok]) -> list[rx.Device]:
    """Every cell's devices, then the margin's (kept as a band only when it holds one)."""
    out: list[rx.Device] = []
    syms: list[_Sym] = []
    loose: list[tuple[rx.Band, Label]] = []
    top, bottom = grid.rows[0][0], grid.rows[-1][1]
    # labels first, then cells: a label printed across a border belongs to one cell, whole
    labels = labels_of([t for t in words if t.size < grid.symbol_max and top <= t.cy < bottom])
    for band in [*grid.bands, grid.margin]:
        mine = [lb for lb in labels if band.contains(_at(lb))]
        found, rest = cell_devices(band, mine)
        grid.devices[band.key] = [s.device for s in found]
        out.extend(s.device for s in found)
        syms.extend(found)
        loose.extend((band, lb) for lb in rest)
    callouts(syms, loose, grid.notes)
    grid.syms = syms
    if grid.devices[grid.margin.key] and grid.margin not in grid.bands:
        grid.bands.append(grid.margin)
    return out


# ------------------------------------------------------------------ levels


def level_of_name(name: str, norm: bx.Target) -> str | None:
    """A cell's level name → the project's level code: `vocab(level_alias)` first (the name as
    printed, or with the label's `LVL`), else a name that is itself a level of the project
    (`03`, `LEVEL 3`). Never a built-in table (D317 (1))."""
    for text in (name, f"{name} LVL", f"{name} LEVEL"):
        if code := norm.alias_for(text):
            return code
    code = bx.norm_level(name)
    if code in norm.levels:
        return code
    venue = bx.parse_venue(name)
    if not venue.pooled and venue.codes and venue.codes[0] in norm.levels:
        return venue.codes[0]
    return None


def _within(a: str, b: str) -> bool:
    """`PARKING` within `PARKING L4`: a label that says less than its row's."""
    return a != b and set(a.split()) < set(b.split())


def name_levels(riser: rx.Riser, norm: bx.Target) -> list[str]:
    """Give every grid cell its level and return the names no alias knows. A labelled cell reads
    its name through `level_of_name`; a cell with no label, or one whose name says less than its
    row's (`PARKING` in the `PARKING L4` row), takes the row's level when every labelled cell of
    the row that has one agrees. Idempotent: called by the job before any Claude call and by
    `build`."""
    unmatched: set[str] = set()
    for sheet in riser.sheets:
        grid: Grid | None = sheet.grid
        if grid is None:
            continue
        for c in grid.cells:
            c.level_code = c.level_source = None
            if c.level_name and (code := level_of_name(c.level_name, norm)):
                c.level_code, c.level_source = code, "alias"
        for ri in range(len(grid.rows)):
            row = [c for c in grid.cells if c.index == ri]
            known = [c for c in row if c.level_source == "alias"]
            codes = {c.level_code for c in known}
            if len(codes) == 1:
                names = {c.level_name or "" for c in known}
                for c in row:
                    if c.level_code is None and (
                        c.level_name is None or any(_within(c.level_name, n) for n in names)
                    ):
                        c.level_code, c.level_source = codes.copy().pop(), "row"
            open_names = {c.level_name for c in row if c.level_name and c.level_code is None}
            for n in open_names:
                # `PARKING` waits for its row: `PARKING L4` is the name that needs the alias
                if not any(_within(n, o) for o in open_names):
                    unmatched.add(n)
    riser.unmatched_levels = sorted(unmatched)
    return riser.unmatched_levels
