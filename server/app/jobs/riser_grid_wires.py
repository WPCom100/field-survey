"""Riser grid wires (T221, D317, D321): the runs, references and Unison landings of a riser drawn
as a grid of cells (`riser_grid`) — what `riser_extract`'s band passes do for a column of level
bands, done again for the grid because the drawing is another one: its symbols are half the size,
a wire bubble stands between two devices 4 pt from each, a run crosses three cells to its network
box, and a Unison chain ends at a printed reference (`TO P-NSPS-DIN CONCOURSE LVL - AREA 45`)
instead of running to its host.

Everything is measured from the drawing itself: a bubble's ring is the box of the curve fragments
drawn round its letter (`rings_of`), tolerances are shares of the symbols' text size (`unit`),
a device is reached where a line ends on the outline drawn round it (`find_outlines`).

`read_wires` reads one sheet, `link` joins what needs the whole file (a reference to a cell of
the other sheet, a run printed at both its ends, the Unison landings), and the cells that still
hold an open run are asked of the Claude API with the grid's own prompt (`cells_to_ask`,
`cell_prompt`, `apply_cell_answer`).

Pure functions over the same types as `riser_extract` (`Bubble`, `Line`, `Landing`), so `build`
drafts a cell's wires exactly as a band's. No database, no network.
"""

from __future__ import annotations

import io
import math
import re
from collections import defaultdict, deque
from dataclasses import dataclass, field
from typing import Any

from PIL import ImageDraw

from app.jobs import bom_extract as bx
from app.jobs import riser_extract as rx
from app.jobs import riser_grid as rg

# ----------------------------------------------------------------- constants

RING_REACH_X = 2.6
RING_REACH_Y = 1.0
"""How far from a code letter's centre its ring's fragments lie, in letter sizes (a ring is
11.7 × 4.9 pt round a 2.9 pt letter; two stacked rings stand 6 pt apart)."""

TOUCH = 0.25
"""Line ends this close (in units) meet: the sheet is drawn to a tenth of a point."""

OUTLINE_MIN = 2.4
OUTLINE_MAX_W = 60.0
OUTLINE_MAX_H = 120.0
OUTLINE_UNDER = 6.0
"""A symbol outline, in units: its smallest side, its largest, and how far under its label the
outline of a symbol labelled from above starts (a DIN enclosure's title has a size line under
it)."""

FRAME_CORNER = 0.5
"""The sides of a frame with rounded corners end this far (units) from each other at most (the
M-TS8's stand 1.1 pt apart each way)."""

WINDOW_X = 35.0
WINDOW_UP = 8.0
"""The window round a symbol's label its outline is looked for in, in units (below it:
`OUTLINE_MAX_H`)."""

BLOCK_SIZE_RATIO = 1.5
BLOCK_LINE_GAP = 0.6
"""Lines of one note: sizes within this ratio (`(NOT BY ETC)` is printed smaller than the note it
ends; a 6 pt reference never joins a 3 pt note), each within this share of its size under the
one before."""

END_LABEL = 3.0
"""A note this close (units) to a run's open end names its far end."""

LINE_LABEL = 3.0
LINE_MIN = 1.0
"""A line with no bubble: the note this close (units) to it is its label; shorter in all than
`LINE_MIN` it is a tick, not a connection."""

SPUR = 2.0
"""An open end this close (units) to the outline of a device the trace reached is a stray tick
on the drawing, not a third end."""

BESIDE = 20.0
"""An open end this close (units) to a device names it in the prompt's hint."""

UNISON_REF_RE = re.compile(r"^TO\s+(?P<what>P-NSPS(?:-DIN)?|NSPS|DIN\s?\d+)\s+(?P<cell>.+)$")
"""A Unison chain's printed landing: `TO P-NSPS-DIN CONCOURSE LVL - AREA 45`, `TO DIN 28
TICKETING LVL - AREA 46`."""
RUN_REF_RE = re.compile(r"^TO\s+(?P<cell>.+?)\s+(?P<what>SNB\d+F)$")
"""A run's printed far end in another cell: `TO CONCOURSE LVL AREA 63 SNB16F`."""
RACK_REF_RE = re.compile(r"^TO\s+(?:THE\s+)?MAIN\s+EQUI+PMENT\s+RACK$")
"""`TO MAIN EQUIIPMENT RACK`, as printed."""
CELL_REF_RE = re.compile(
    r"^(?P<name>.+?)\s+(?:LVL|LEVEL)\.?\s*-?\s*AREA\s+(?P<area>[A-Z0-9]+)$", re.IGNORECASE
)

PANEL_ROLES = (bx.ROLE_RELAY, bx.ROLE_FOUNDRY)
CHAIN_ROLES = (bx.ROLE_STATION, bx.ROLE_SENSOR, bx.ROLE_TOUCHSCREEN)
"""What a Unison chain strings together; its chips are joined through these symbols."""

# ------------------------------------------------------------------- types


@dataclass
class Ring:
    """A wire bubble as drawn: its letter, the box of its outline, the cell it stands in."""

    code: str
    box: rx.Box
    band: rx.Band
    tok: rx.Tok
    fragments: int
    bubble: rx.Bubble | None = None  # a run's (`U` chips have none)

    @property
    def bbox(self) -> list[float]:
        return rx._pt_box(self.box)


@dataclass
class Trace:
    """What following a ring's line reached."""

    hits: dict[int, tuple[int, rx.Device]] = field(default_factory=dict)  # id → (hops, device)
    via: list[Ring] = field(default_factory=list)  # rings of the same code passed through
    foreign: list[Ring] = field(default_factory=list)  # rings of another code met
    dead: list[tuple[float, float]] = field(default_factory=list)  # ends that join nothing
    seen: set[int] = field(default_factory=set)  # the ink pieces followed

    def reached(self) -> list[rx.Device]:
        return [d for _, d in sorted(self.hits.values(), key=lambda h: h[0])]


# ------------------------------------------------------------------- rings


def rings_of(
    bands: list[rx.Band],
    words: list[rx.Tok],
    curves: list[tuple[float, float, float, float]],
    symbol_max: float,
) -> list[Ring]:
    """Every wire bubble of the sheet's cells: a lone code letter ringed by enough curve
    fragments, its box the fragments' own (`U` chips too). Reading order."""
    out: list[Ring] = []
    for t in words:
        if t.text not in rx.CODES or t.size >= symbol_max:
            continue
        band = next((b for b in bands if b.contains(t)), None)
        if band is None:
            continue  # the legend's
        rx_, ry = RING_REACH_X * t.size, RING_REACH_Y * t.size
        near = [
            c
            for c in curves
            if abs((c[0] + c[2]) / 2 - t.cx) <= rx_ and abs((c[1] + c[3]) / 2 - t.cy) <= ry
        ]
        if len(near) < rx.BUBBLE_MIN_FRAGMENTS:
            continue
        box = (
            min(c[0] for c in near),
            min(c[1] for c in near),
            max(c[2] for c in near),
            max(c[3] for c in near),
        )
        out.append(Ring(t.text, box, band, t, len(near)))
    out.sort(key=lambda r: (r.band.page, r.tok.top, r.tok.x0))
    return out


# ---------------------------------------------------------------- outlines


def _is_dash(s: rx.Seg, rows: list[rg.Rule], cols: list[rg.Rule]) -> bool:
    (ax, ay), (bx_, by) = s
    if abs(ay - by) < 0.3:
        return any(
            abs(r.pos - ay) <= rg.RULE_LINE_TOL_PT and r.lo - 0.5 <= min(ax, bx_) <= r.hi
            for r in rows
        )
    if abs(ax - bx_) < 0.3:
        return any(
            abs(r.pos - ax) <= rg.RULE_LINE_TOL_PT and r.lo - 0.5 <= min(ay, by) <= r.hi
            for r in cols
        )
    return False


def _frame(a: rg.Label, near: list[rx.Seg], unit: float) -> rx.Box | None:
    """The outline of a symbol drawn with rounded corners (a touchscreen): the box of the ink
    joined end to end with the first long horizontal stroke under its label — its four sides,
    whose ends stand a corner's radius apart (`FRAME_CORNER`: the arcs between them are not in
    the vector layer); a wire that meets a side midway is not one of them."""
    touch = FRAME_CORNER * unit
    parent = list(range(len(near)))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    ends = [(i, p) for i, s in enumerate(near) for p in s]
    ends.sort(key=lambda e: e[1])
    for n, (i, p) in enumerate(ends):
        for j, q in ends[n + 1 :]:
            if q[0] - p[0] > touch:
                break
            if abs(q[1] - p[1]) <= touch:
                parent[root(i)] = root(j)
    tops = [
        (min(s[0][1], s[1][1]), i)
        for i, s in enumerate(near)
        if abs(s[0][1] - s[1][1]) < 0.3
        and abs(s[0][0] - s[1][0]) >= OUTLINE_MIN * unit
        and -1.0 <= s[0][1] - a.bottom <= OUTLINE_UNDER * unit
        and min(s[0][0], s[1][0]) - unit <= a.cx <= max(s[0][0], s[1][0]) + unit
    ]
    if not tops:
        return None
    first = root(min(tops)[1])
    pts = [p for i, s in enumerate(near) if root(i) == first for p in s]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    box = (min(xs), min(ys), max(xs), max(ys))
    w, h = box[2] - box[0], box[3] - box[1]
    if not (OUTLINE_MIN * unit <= w <= OUTLINE_MAX_W * unit):
        return None
    return box if OUTLINE_MIN * unit <= h <= OUTLINE_MAX_H * unit else None


def find_outlines(grid: rg.Grid, segs: list[rx.Seg], rings: list[Ring], unit: float) -> None:
    """The outline drawn round each symbol (`Device.outline`): the largest rectangle holding its
    label (a relay or Foundry panel is labelled inside its cabinet), else the one that starts
    right under it (an enclosure, the rack, an EBDK, a station), else a frame with rounded
    corners there (`_frame`). A symbol drawn with neither (a sensor's circles) has none."""
    lo, max_w, max_h = OUTLINE_MIN * unit, OUTLINE_MAX_W * unit, OUTLINE_MAX_H * unit
    ring_boxes = rx._BoxIndex()
    for r in rings:
        ring_boxes.add(r.box, r)
    for s in grid.syms:
        a = s.anchor
        x0, x1 = a.cx - WINDOW_X * unit, a.cx + WINDOW_X * unit
        y0, y1 = a.top - WINDOW_UP * unit, a.bottom + max_h + OUTLINE_UNDER * unit
        near = [
            sg
            for sg in segs
            if all(x0 <= p[0] <= x1 and y0 <= p[1] <= y1 for p in sg)
            and not any(
                rx._in_box(sg[0], b, 0.5) and rx._in_box(sg[1], b, 0.5)
                for b, _ in ring_boxes.near(sg[0])
            )
        ]
        boxes = rx.symbol_boxes(near, max_w=max_w, max_h=max_h, min_pt=lo)
        area = lambda b: (b[2] - b[0]) * (b[3] - b[1])  # noqa: E731
        holding = [b for b in boxes if b[0] <= a.cx <= b[2] and b[1] <= a.cy <= b[3]]
        if holding:
            s.device.outline = max(holding, key=area)
            continue
        under = [
            b
            for b in boxes
            if -1.0 <= b[1] - a.bottom <= OUTLINE_UNDER * unit
            and b[0] - unit <= a.cx <= b[2] + unit
        ]
        if under:
            top = min(b[1] for b in under)
            s.device.outline = max((b for b in under if b[1] - top <= 0.5), key=area)
        else:
            s.device.outline = _frame(a, near, unit)


# --------------------------------------------------------------------- ink


class Ink:
    """The sheet's wires as a graph: every straight piece of vector ink that is no bubble
    outline, no cell border and no detail inside a symbol, joined end to end (`touch`; a
    crossing is no joint)."""

    def __init__(
        self,
        segs: list[rx.Seg],
        rings: list[Ring],
        devices: list[rx.Device],
        dashes: tuple[list[rg.Rule], list[rg.Rule]],
        unit: float,
    ):
        self.unit = unit
        self.touch = TOUCH * unit
        self.rings = rx._BoxIndex()
        for r in rings:
            self.rings.add(r.box, r)
        self.drawn = rx._BoxIndex()
        self.devices = {id(d): d for d in devices}
        for d in devices:
            if d.outline is not None:
                self.drawn.add(d.outline, d)
        t = self.touch

        def inside(s: rx.Seg, index: rx._BoxIndex, tol: float) -> bool:
            return any(
                rx._in_box(s[0], b, tol) and rx._in_box(s[1], b, tol) for b, _ in index.near(s[0])
            )

        # a stroke drawn twice is one piece: its copy would join its open end
        once = {
            tuple(sorted((round(a[0], 1), round(a[1], 1)) for a in s)): s
            for s in segs
            if not inside(s, self.rings, t)
            and not inside(s, self.drawn, t)
            and not _is_dash(s, *dashes)
        }
        self.pieces: list[rx.Seg] = list(once.values())
        self.cell = 4 * t
        self.ends: dict[tuple[int, int], list[tuple[int, tuple[float, float]]]] = defaultdict(list)
        for i, s in enumerate(self.pieces):
            for p in s:
                self.ends[self._key(p)].append((i, p))

    def _key(self, p: tuple[float, float]) -> tuple[int, int]:
        return (round(p[0] / self.cell), round(p[1] / self.cell))

    def joined(self, p: tuple[float, float], i: int) -> list[int]:
        gx, gy = self._key(p)
        t = self.touch
        return [
            j
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for j, q in self.ends[(gx + dx, gy + dy)]
            if j != i and abs(p[0] - q[0]) <= t and abs(p[1] - q[1]) <= t
        ]

    def at(self, box: rx.Box) -> list[int]:
        """The pieces with an end on the box (a ring, an outline)."""
        t, c = self.touch, self.cell
        return sorted(
            {
                i
                for gx in range(round((box[0] - t) / c) - 1, round((box[2] + t) / c) + 2)
                for gy in range(round((box[1] - t) / c) - 1, round((box[3] + t) / c) + 2)
                for i, p in self.ends[(gx, gy)]
                if rx._in_box(p, box, t)
            }
        )

    def ring_at(self, p: tuple[float, float]) -> Ring | None:
        return next((r for b, r in self.rings.near(p) if rx._in_box(p, b, self.touch)), None)

    def device_at(self, p: tuple[float, float]) -> rx.Device | None:
        hit = [(b, d) for b, d in self.drawn.near(p) if rx._in_box(p, b, self.touch)]
        if not hit:
            return None
        return min(hit, key=lambda h: (h[0][2] - h[0][0]) * (h[0][3] - h[0][1]))[1]

    def follow(self, start: Ring) -> Trace:
        """The ink joined to a ring, followed to what it reaches: through rings of the same
        code, stopped by a device's outline, a ring of another code or a dead end."""
        t = Trace()
        visited = {id(start)}
        queue = deque((i, 0) for i in self.at(start.box))
        t.seen = {i for i, _ in queue}
        while queue:
            i, hops = queue.popleft()
            for p in self.pieces[i]:
                r = self.ring_at(p)
                if r is not None and id(r) in visited:
                    continue
                if r is not None:
                    if r.code != start.code:
                        t.foreign.append(r)
                        continue
                    visited.add(id(r))
                    t.via.append(r)
                    nxt = self.at(r.box)
                elif (d := self.device_at(p)) is not None:
                    t.hits.setdefault(id(d), (hops, d))
                    continue
                else:
                    nxt = self.joined(p, i)
                    if not nxt:
                        t.dead.append(p)
                for j in nxt:
                    if j not in t.seen:
                        t.seen.add(j)
                        queue.append((j, hops + 1))
        return t


# -------------------------------------------------------------------- text


@dataclass(frozen=True)
class Block:
    """A printed note: the lines of one text block, top to bottom."""

    text: str
    box: rx.Box
    size: float


def blocks_of(
    grid: rg.Grid,
    words: list[rx.Tok],
    rings: list[Ring],
    devices: list[rx.Device],
    unit: float,
) -> list[Block]:
    """Every note printed beside the wires: the text of the grid's rows that is no cell label, no
    symbol's own label or callout, no bubble letter and not printed inside a symbol — its lines
    joined into blocks (lines of like size that follow each other and overlap across)."""
    top, bottom = grid.rows[0][0], grid.rows[-1][1]
    cap = rg.LABEL_SIZE_SHARE * grid.label_size if grid.label_size else rg.LABEL_MIN_SIZE
    letters = {r.tok for r in rings}
    own = {t for s in grid.syms for p in s.parts for t in p.toks}
    boxes = [d.outline for d in devices if d.outline is not None]
    free = [
        t
        for t in words
        if top <= t.cy < bottom
        and t.size < cap
        and t not in letters
        and t not in own
        and not any(rx._in_box((t.cx, t.cy), b, 0) for b in boxes)
    ]
    labels = [
        lb
        for lb in rg.labels_of(free)
        if not (
            rg.QTY_RE.match(lb.upper) or rg.ROOM_RE.match(lb.upper) or rg.TBD_RE.match(lb.upper)
        )
        and any(ch.isalnum() for ch in lb.text)
    ]
    labels.sort(key=lambda lb: (lb.top, lb.x0))
    groups: list[list[rg.Label]] = []
    for lb in labels:
        for g in groups:
            last = g[-1]
            big, small = max(lb.size, last.size), min(lb.size, last.size)
            if (
                big <= BLOCK_SIZE_RATIO * small
                and -0.3 * big <= lb.top - max(x.bottom for x in g) <= BLOCK_LINE_GAP * big
                and lb.x0 <= max(x.x1 for x in g)
                and lb.x1 >= min(x.x0 for x in g)
            ):
                g.append(lb)
                break
        else:
            groups.append([lb])
    out = []
    for g in groups:
        x0, top = min(x.x0 for x in g), min(x.top for x in g)
        box = (x0, top, max(x.x1 for x in g), max(x.bottom for x in g))
        out.append(Block(" ".join(x.text for x in g), box, max(x.size for x in g)))
    return out


def _gap(p: tuple[float, float], b: rx.Box) -> float:
    return math.hypot(max(b[0] - p[0], 0, p[0] - b[2]), max(b[1] - p[1], 0, p[1] - b[3]))


def block_at(points: list[tuple[float, float]], blocks: list[Block], reach: float) -> Block | None:
    """The block nearest any of the points, within `reach`."""
    best, dist = None, reach
    for b in blocks:
        d = min(_gap(p, b.box) for p in points)
        if d <= dist:
            best, dist = b, d
    return best


# ------------------------------------------------------------------- wires


@dataclass(frozen=True)
class Reference:
    """A printed reference at a line's open end: the device of another cell the line goes to.
    Resolved over the whole file by `link` (the cell may be on the other sheet)."""

    kind: str  # unison (a chain's landing) | run (a wire's far end)
    text: str
    box: rx.Box
    what: str  # P-NSPS-DIN | DIN28 | SNB16F | RACK
    name: str | None  # the cell's level name (`CONCOURSE`), None for the rack
    area: str | None


@dataclass
class Chain:
    """One Unison chain: `U` chips strung through stations and sensors, the hosts its line
    reaches and the references printed at its open ends, each with the chip that shows it."""

    chips: list[Ring]
    hosts: list[tuple[rx.Device, Ring]]
    refs: list[tuple[Reference, Ring]]


@dataclass
class Wires:
    """What the wire pass keeps of one grid sheet, for `link` and the cell prompt."""

    unit: float
    rings: list[Ring]
    chains: list[Chain]
    refs: dict[str, Reference]  # a run bubble's id → the reference printed at its open end


def reference_of(block: Block | None) -> Reference | None:
    if block is None:
        return None
    t = rg._norm(block.text)
    if RACK_REF_RE.match(t):
        return Reference("run", t, block.box, "RACK", None, None)
    if (m := UNISON_REF_RE.match(t)) and (c := CELL_REF_RE.match(m["cell"])):
        what = re.sub(r"\s+", "", m["what"])
        return Reference("unison", t, block.box, what, rg._norm(c["name"]), c["area"].upper())
    if (m := RUN_REF_RE.match(t)) and (c := CELL_REF_RE.match(m["cell"])):
        return Reference("run", t, block.box, m["what"], rg._norm(c["name"]), c["area"].upper())
    return None


def _name(d: rx.Device) -> str:
    return d.name or d.label


def _ends(ring: Ring, reached: list[tuple[int, rx.Device]]) -> tuple[rx.Device, rx.Device]:
    """Which of a run's two devices it starts at: an EBDK for a panic run (T206); else the one
    the bubble stands at (fewest joints away, then the one in the bubble's own cell); a bubble
    midway between two reads From the panel To what feeds it, as the Tower's rows do; else left
    to right."""
    (h1, d1), (h2, d2) = reached
    ebdk = [d for d in (d1, d2) if d.role == bx.ROLE_EBDK]
    if ring.code == "P" and len(ebdk) == 1:
        first = ebdk[0]
    elif h1 != h2:
        first = d1 if h1 < h2 else d2
    elif (d1.band is ring.band) != (d2.band is ring.band):
        first = d1 if d1.band is ring.band else d2
    elif (d1.role in PANEL_ROLES) != (d2.role in PANEL_ROLES):
        first = d1 if d1.role in PANEL_ROLES else d2
    else:
        first = min((d1, d2), key=lambda d: (d.bbox[0], d.bbox[1]))
    return first, d2 if first is d1 else d1


def _far(b: rx.Bubble, frm: rx.Device, to: rx.Device) -> None:
    """A run's far end: a device of its own cell by id, of another cell by reference."""
    if to.band is frm.band:
        b.to_device, b.to_label, b.to_ref = to.id, None, None
    else:
        b.to_device, b.to_label, b.to_ref = None, _name(to), to


def _beside(p: tuple[float, float], ink: Ink, band: rx.Band) -> str | None:
    """The device an open end stops beside, for the prompt's hint."""
    best: tuple[float, rx.Device] | None = None
    for box, d in ink.drawn.near(p):
        gap = _gap(p, box)
        if gap <= BESIDE * ink.unit and (best is None or gap < best[0]):
            best = (gap, d)
    if best is None:
        return None
    where = "" if best[1].band is band else f" in {best[1].band.label or 'the margin'}"
    return f"stops {best[0]:.0f} pt from {_name(best[1])}{where}"


def _settle(
    ring: Ring, t: Trace, ink: Ink, blocks: list[Block], refs: dict[str, Reference]
) -> None:
    """One run bubble's endpoints from its trace. Two devices and no open end: the run is traced.
    One device and one open end at a printed note: From the device To the note — a reference to
    another cell's device (`link` finds it) or a far-end label. Anything else stays open for the
    model, with what the trace saw as its hint; the near device stands when the trace reached
    only one."""
    b = ring.bubble
    assert b is not None
    reached = sorted(t.hits.values(), key=lambda h: h[0])
    boxes = [d.outline for _, d in reached if d.outline is not None]
    dead = [p for p in t.dead if not any(_gap(p, o) <= SPUR * ink.unit for o in boxes)]
    note = block_at(dead, blocks, END_LABEL * ink.unit) if dead else None
    b.via = [r.bubble.id for r in t.via if r.bubble is not None]
    if not t.foreign and len(reached) == 2 and not dead:
        frm, to = _ends(ring, reached)
        b.band = frm.band
        b.from_device, b.from_label = frm.id, _name(frm)
        _far(b, frm, to)
        b.confidence, b.endpoint_source = rx.TRACE_CONFIDENCE, "trace"
        return
    if note is not None:
        b.output_label = note.text
    if len(reached) == 1:
        frm = reached[0][1]
        b.band = frm.band
        b.from_device, b.from_label = frm.id, _name(frm)
        if not t.foreign and len(dead) == 1 and note is not None:
            if (ref := reference_of(note)) is not None and ref.kind == "run":
                refs[b.id] = ref
            b.confidence, b.endpoint_source = rx.LABEL_CONFIDENCE, "label"
            return
    parts = []
    if reached:
        parts.append("reaches " + ", ".join(_hint_name(d, b.band) for _, d in reached))
    for p in dead:
        if note is not None and _gap(p, note.box) <= END_LABEL * ink.unit:
            parts.append(f"ends at the note '{note.text}'")
        elif (beside := _beside(p, ink, b.band)) is not None:
            parts.append(beside)
        else:
            parts.append("ends open")
    if t.foreign:
        parts.append("meets a bubble of another code")
    b.trace_hint = "; ".join(dict.fromkeys(parts)) or None


def _hint_name(d: rx.Device, band: rx.Band) -> str:
    return d.id if d.band is band else f"{_name(d)} in {d.band.label or 'the margin'}"


def _fold_twins(bubbles: list[rx.Bubble], sheet: rx.Sheet) -> None:
    """A run drawn with a bubble at each end is one run (D206): the first in reading order keeps
    it, the other is `merged_into` it."""
    by_id = {b.id: b for b in bubbles}
    for b in bubbles:
        if b.endpoint_source != "trace" or b.merged_into or b.twin:
            continue
        for oid in b.via:
            o = by_id.get(oid)
            if o is None or o.endpoint_source != "trace" or o.merged_into or o.twin:
                continue
            if _pair(sheet, b) == _pair(sheet, o):
                b.twin, o.merged_into = o, b.id
                break


def _from(sheet: rx.Sheet, b: rx.Bubble) -> rx.Device | None:
    return next((d for d in sheet.band_devices(b.band) if d.id == b.from_device), None)


def _to(sheet: rx.Sheet, b: rx.Bubble) -> rx.Device | None:
    if b.to_ref is not None:
        return b.to_ref
    return next((d for d in sheet.band_devices(b.band) if d.id == b.to_device), None)


def _pair(sheet: rx.Sheet, b: rx.Bubble) -> frozenset[int]:
    return frozenset(id(d) for d in (_from(sheet, b), _to(sheet, b)))


def lines_of(sheet: rx.Sheet, ink: Ink, blocks: list[Block], used: set[int]) -> list[rx.Line]:
    """The lines with no bubble (D192) of a grid sheet: every piece of ink that leaves a device's
    outline and belongs to no run and no Unison chain, followed to its ends — the load arrows,
    the 0-10V leaders, the feed arrows, the EBDK sense feed. Its label is the note printed
    beside it; a device's arrows at one note are one line. A line with no note that reaches no
    second device is a drawing detail."""
    unit = ink.unit
    claimed: set[int] = set(used)
    by_key: dict[tuple[Any, ...], dict[str, Any]] = {}
    for d in sheet.devices:
        box = d.outline
        if box is None or d.role in (bx.ROLE_STATION, bx.ROLE_SENSOR):
            continue
        for start in ink.at(box):
            if start in claimed:
                continue
            comp = [start]
            claimed.add(start)
            others: list[rx.Device] = []
            queue = deque([start])
            while queue:
                i = queue.popleft()
                for p in ink.pieces[i]:
                    o = ink.device_at(p)
                    if o is not None:
                        if o is not d and o not in others:
                            others.append(o)
                        continue
                    for j in ink.joined(p, i):
                        if j not in claimed:
                            claimed.add(j)
                            comp.append(j)
                            queue.append(j)
            pieces = [ink.pieces[i] for i in comp]
            if sum(rx._seg_len(s) for s in pieces) < LINE_MIN * unit:
                continue
            pts = [p for s in pieces for p in _samples(s, unit)]
            note = block_at(pts, blocks, LINE_LABEL * unit)
            if note is None and not others:
                continue
            key = (id(d), note.text) if note else (id(d), "piece", start)
            e = by_key.setdefault(key, {"d": d, "pts": [], "others": [], "note": note})
            e["pts"].extend(pts)
            e["others"].extend(o for o in others if o not in e["others"])
    out: list[rx.Line] = []
    for e in sorted(
        by_key.values(), key=lambda e: (min(p[1] for p in e["pts"]), min(p[0] for p in e["pts"]))
    ):
        d: rx.Device = e["d"]
        xs, ys = [p[0] for p in e["pts"]], [p[1] for p in e["pts"]]
        label = e["note"].text if e["note"] else None
        to = e["others"][0] if e["others"] else None
        guess = rx.label_guess(label)
        ln = rx.Line(
            id=f"l{len(out) + 1}",
            band=d.band,
            bbox=rx._grow(
                [
                    round(min(xs), 1),
                    round(min(ys), 1),
                    round(max(xs) - min(xs), 1),
                    round(max(ys) - min(ys), 1),
                ],
                unit,
                unit,
            ),
            extraction="text",
            label=label,
            from_device=d.id,
            from_label=_name(d),
            guess=guess,
            guess_confidence=rx.LABEL_GUESS_CONFIDENCE if guess else 0.0,
            guess_source="label" if guess else None,
            guess_reason="load" if rx.is_load_label(label) else None,
            confidence=rx.TEXT_CONFIDENCE if to else rx.LABEL_GUESS_CONFIDENCE,
            endpoint_source="geometry",
        )
        if to is not None and to.band is d.band:
            ln.to_device = to.id
        elif to is not None:
            ln.to_label = _name(to)
        else:
            ln.to_label = label
        out.append(ln)
    return out


def _samples(s: rx.Seg, unit: float) -> list[tuple[float, float]]:
    """Points along a piece, a unit apart: a note printed over the middle of a line is near it."""
    (ax, ay), (bx_, by) = s
    n = max(1, int(rx._seg_len(s) / unit))
    return [(ax + (bx_ - ax) * k / n, ay + (by - ay) * k / n) for k in range(n + 1)]


def chains_of(
    rings: list[Ring], traces: dict[int, Trace], ink: Ink, blocks: list[Block]
) -> list[Chain]:
    """The sheet's Unison chains: `U` chips whose lines meet (a sensor's circles are no outline:
    the line runs through them) or that stand at one station, sensor or screen. Each chain with
    the hosts its line reaches (`rx.HOST_ROLES`) and the references at its open ends."""
    chips = [r for r in rings if r.code == "U"]
    parent = {id(r): id(r) for r in chips}

    def root(k: int) -> int:
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    at: dict[int, int] = {}  # a chain symbol → the first chip that stands at it
    for r in chips:
        t = traces[id(r)]
        for v in t.via:
            parent[root(id(r))] = root(id(v))
        for _, d in t.hits.values():
            if d.role in CHAIN_ROLES:
                if id(d) in at:
                    parent[root(id(r))] = root(at[id(d)])
                else:
                    at[id(d)] = id(r)
    groups: dict[int, list[Ring]] = defaultdict(list)
    for r in chips:
        groups[root(id(r))].append(r)
    out: list[Chain] = []
    for group in groups.values():
        hosts: dict[int, tuple[rx.Device, Ring]] = {}
        refs: dict[rx.Box, tuple[Reference, Ring]] = {}
        for r in group:
            t = traces[id(r)]
            for _, d in t.hits.values():
                if d.role in rx.HOST_ROLES:
                    hosts.setdefault(id(d), (d, r))
            for p in t.dead:
                ref = reference_of(block_at([p], blocks, END_LABEL * ink.unit))
                if ref is not None and ref.kind == "unison":
                    refs.setdefault(ref.box, (ref, r))
        out.append(Chain(group, list(hosts.values()), list(refs.values())))
    return out


def read_wires(
    sheet: rx.Sheet,
    grid: rg.Grid,
    words: list[rx.Tok],
    segs: list[rx.Seg],
    curves: list[tuple[float, float, float, float]],
) -> None:
    """The wires of one grid sheet, onto the sheet: its run bubbles with the endpoints the
    geometry settles (`_settle`), the count of `U` chips, the lines with no bubble; the Unison
    chains and the printed references wait on the grid (`grid.wires`) for `link`."""
    small = sorted(t.size for t in words if t.size < grid.symbol_max)
    if not small:
        return
    unit = small[len(small) // 2]
    rings = rings_of(sheet.bands, words, curves, grid.symbol_max)
    find_outlines(grid, segs, rings, unit)
    ink = Ink(segs, rings, sheet.devices, rg.dashed_rules(segs), unit)
    blocks = blocks_of(grid, words, rings, sheet.devices, unit)
    traces = {id(r): ink.follow(r) for r in rings}
    bubbles: list[rx.Bubble] = []
    for r in rings:
        if r.code == "U":
            continue
        r.bubble = rx.Bubble(
            id=f"b{len(bubbles) + 1}",
            band=r.band,
            code=r.code,
            bbox=r.bbox,
            fragments=r.fragments,
            extraction="text",
        )
        bubbles.append(r.bubble)
    refs: dict[str, Reference] = {}
    for r in rings:
        if r.bubble is not None:
            _settle(r, traces[id(r)], ink, blocks, refs)
    _fold_twins(bubbles, sheet)
    sheet.bubbles = bubbles
    sheet.unison_links = sum(1 for r in rings if r.code == "U")
    used = set().union(*(t.seen for t in traces.values())) if traces else set()
    sheet.lines = lines_of(sheet, ink, blocks, used)
    grid.wires = Wires(unit, rings, chains_of(rings, traces, ink, blocks), refs)


# -------------------------------------------------------------------- link


def _cells(riser: rx.Riser) -> list[tuple[rx.Sheet, rx.Band, str, str]]:
    out = []
    for s in riser.sheets:
        if s.grid is None:
            continue
        for c in s.grid.cells:
            if c.label and (m := rg.CELL_LABEL_RE.match(c.label)):
                out.append((s, c, rg._norm(m["name"]), m["area"].upper()))
    return out


def targets_of(riser: rx.Riser, ref: Reference) -> list[rx.Device]:
    """The devices a reference names: the rack, or what stands in the cell it names — the NSPS
    kit (`P-NSPS-DIN`), the NSPS of a DIN enclosure of that size (`DIN 28`), the network box. One
    is an answer; none or two are reported, never guessed."""
    if ref.what == "RACK":
        return [
            d
            for s in riser.sheets
            for d in s.devices
            if d.role == bx.ROLE_RACK and not rg.is_din(d)
        ]
    cells = [(s, c, n) for s, c, n, a in _cells(riser) if a == ref.area]
    exact = [x for x in cells if x[2] == ref.name]
    # `PARKING L4 LVL - AREA 66` names the cell labelled `PARKING LVL - AREA 66`
    loose = [
        x for x in cells if rg._within(x[2], ref.name or "") or rg._within(ref.name or "", x[2])
    ]
    out: list[rx.Device] = []
    for s, c, _ in exact or loose:
        for d in s.band_devices(c):
            enclosure = re.sub(r"\s+", "", str(d.ref.get("enclosure") or "")).upper()
            if ref.what.startswith(("P-NSPS", "NSPS")):
                hit = d.role == bx.ROLE_NSPS and not enclosure.startswith("DIN")
            elif ref.what.startswith("DIN"):
                # the box itself (T229, D328), or the NSPS a box of its own stands for
                hit = d.role in rx.HOST_ROLES and re.match(rf"{ref.what}(?!\d)", enclosure)
            else:
                hit = d.model.upper() == ref.what
            if hit:
                out.append(d)
    return out


def link(riser: rx.Riser) -> None:
    """What needs the whole file: each printed reference to its device (the cell may be on the
    other sheet), a run labelled at both its ends folded into one (the rack's `TO CONCOURSE LVL
    AREA 63 SNB16F` and that box's `TO MAIN EQUIPMENT RACK`), and the Unison landings — one per
    (cell, host) from the chains that reach one host, by their line or by their reference."""
    sheets = [s for s in riser.sheets if s.grid is not None and s.grid.wires is not None]
    for s in sheets:
        wires: Wires = s.grid.wires
        for b in s.bubbles:
            ref = wires.refs.get(b.id)
            frm = _from(s, b)
            if ref is None or frm is None:
                continue
            found = [d for d in targets_of(riser, ref) if d is not frm]
            if len(found) == 1:
                _far(b, frm, found[0])
            else:
                s.grid.notes.append(
                    {
                        "note": "reference_unresolved",
                        "band": b.band.key,
                        "text": ref.text,
                        "found": len(found),
                        "bbox": rx._pt_box(ref.box),
                    }
                )
    labelled = [(s, b) for s in sheets for b in s.bubbles if b.endpoint_source == "label"]
    for i, (s, b) in enumerate(labelled):
        if b.merged_into or b.twin or _to(s, b) is None:
            continue
        for o_sheet, o in labelled[i + 1 :]:
            if o.merged_into or o.twin or o.code != b.code:
                continue
            if _from(o_sheet, o) is _to(s, b) and _to(o_sheet, o) is _from(s, b):
                b.twin, o.merged_into = o, b.id
                break
    for s in sheets:
        wires = s.grid.wires
        found_l: dict[tuple[int, int], rx.Landing] = {}
        for chain in wires.chains:
            hosts: dict[int, tuple[rx.Device, Ring, str | None]] = {
                id(d): (d, chip, None) for d, chip in chain.hosts
            }
            for ref, chip in chain.refs:
                devs = targets_of(riser, ref)
                if len(devs) != 1:
                    s.grid.notes.append(
                        {
                            "note": "unison_reference_unresolved",
                            "band": chip.band.key,
                            "text": ref.text,
                            "found": len(devs),
                            "bbox": rx._pt_box(ref.box),
                        }
                    )
                    continue
                hosts.setdefault(id(devs[0]), (devs[0], chip, ref.text))
            first = chain.chips[0]
            if len(hosts) != 1:
                if hosts or not chain.refs:
                    s.grid.notes.append(
                        {
                            "note": "unison_two_hosts" if hosts else "unison_no_landing",
                            "band": first.band.key,
                            "chips": len(chain.chips),
                            "bbox": first.bbox,
                            **({"hosts": [_name(h[0]) for h in hosts.values()]} if hosts else {}),
                        }
                    )
                continue
            host, shown, text = next(iter(hosts.values()))
            for chip in chain.chips:
                key = (id(chip.band), id(host))
                if key in found_l:
                    found_l[key].chips += 1
                    continue
                at = shown if shown.band is chip.band else chip
                found_l[key] = rx.Landing(
                    id=f"u{len(found_l) + 1}",
                    band=chip.band,
                    bbox=at.bbox,
                    host=host,
                    reference=text,
                )
        s.landings = list(found_l.values())


# ------------------------------------------------------- the Claude API pass

GRID_SYSTEM_PROMPT = """You read ETC lighting-control riser diagrams for a field-survey app.

This riser sheet is drawn as a grid of cells bordered by dashed rules: one cell per building
level and area, its label (CONCOURSE LVL - AREA 45) printed at its lower left. Every cell of one
row is the same level. A cell shows its area's devices as symbols: Echo relay panels (a tag such
as H2NB1-RP1 over ECHO ERP-FT-481P), Foundry panels (FOUNDRY UFMP4 / UFMP8), EBDK emergency
bypass kits, NSPS station power supplies (PARADIGM P-NSPS-DIN W/ENCLOSURE, or a DIN14 / DIN28
WALL-MOUNTED enclosure listing 1 - P-NSPS-D), DIN8 WALL-MOUNTED enclosures holding a DMX gateway,
the EQUIPMENT RACK, SNB16F network boxes, touchscreens, and the Paradigm stations and sensors
with a QTY: nn callout under each.

Wires are drawn as small stadium-shaped bubbles with one letter, the wire identification code: X
= DMX, N = network (ETCNet), NG = network with ground, F = fibre, P = panic, U = Unison. The
letter is never a quantity. A wire runs from the device its bubble stands at to another device,
often in another cell: most network runs cross several cells to an SNB16F network box. A wire
that ends at a printed note instead (TO CONCOURSE LVL AREA 63 SNB16F, TO NEAREST ETC NETWORK
CONNECTION, UP TO 48 DMX OUTPUTS TO F59 FIXTURES) goes where the note says. A small unlabelled
box drawn beside a symbol (a NET/AC PLUG-IN beside a touchscreen) is part of that device.

Most runs have been traced along their lines already. You are asked only about the bubbles
marked OPEN: the ones whose line the tracing could not follow to both ends, with what it saw.

Answer only in the JSON schema you were given; coordinates are pixels of the cell image;
confidence is your own estimate from 0 to 1, below 0.7 when you are guessing."""

ENDPOINT_ROLES = (
    bx.ROLE_RELAY,
    bx.ROLE_FOUNDRY,
    bx.ROLE_EBDK,
    bx.ROLE_RACK,
    bx.ROLE_NSPS,
    bx.ROLE_TOUCHSCREEN,
    bx.ROLE_OTHER,
)
"""What a run ends at: every symbol but the stations and sensors of the Unison chains."""


def open_bubbles(sheet: rx.Sheet, band: rx.Band) -> list[rx.Bubble]:
    """The cell's runs the geometry did not settle: no trace, no printed label with its device."""
    return [b for b in sheet.band_bubbles(band) if b.endpoint_source is None and not b.merged_into]


def cells_to_ask(sheet: rx.Sheet) -> list[rx.Band]:
    """The cells with an endpoint the geometry could not settle: one Claude call each. A cell
    with nothing to settle makes no call."""
    if sheet.grid is None:
        return []
    return [band for band in sheet.bands if open_bubbles(sheet, band)]


def sheet_overview(pdf_bytes: bytes, sheet: rx.Sheet, band: rx.Band) -> tuple[bytes, rx.Crop]:
    """The whole grid at low resolution with the cell outlined in red, and its geometry (so the
    prompt can say where the other cells' devices are in it)."""
    x0 = min(b.x0 for b in sheet.bands) - rx.CROP_PAD_PT
    x1 = max(b.x1 for b in sheet.bands) + rx.CROP_PAD_PT
    top = min(b.top for b in sheet.bands) - rx.CROP_PAD_PT
    bottom = max(b.bottom for b in sheet.bands) + rx.CROP_PAD_PT
    scale = min(rx.OVERVIEW_MAX_PX / (bottom - top), rx.OVERVIEW_MAX_PX / (x1 - x0))
    img = rx.render(pdf_bytes, sheet.page - 1, scale, (x0, top, x1, bottom))
    ox, oy = max(0.0, x0), max(0.0, top)
    ImageDraw.Draw(img).rectangle(
        [
            (band.x0 - ox) * scale,
            (band.top - oy) * scale,
            (band.x1 - ox) * scale,
            (band.bottom - oy) * scale,
        ],
        outline=(220, 0, 0),
        width=3,
    )
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), rx.Crop(buf.getvalue(), scale, ox, oy, img.size[0], img.size[1])


def _ref_id(d: rx.Device) -> str:
    return f"{d.band.key}/{d.id}"


def cell_prompt(
    sheet: rx.Sheet, band: rx.Band, crop: rx.Crop, overview: rx.Crop, levels_known: list[str]
) -> str:
    """The user turn for one cell: the grid, what is known, the bubbles left open."""
    rows: dict[int, list[rx.Band]] = defaultdict(list)
    for b in sheet.bands:
        if b.kind == "cell":
            rows[b.index].append(b)
    lines = [
        f"Riser sheet {sheet.drawing}, page {sheet.page}, a grid of cells. The first image is the "
        f"cell {band.label or '(the margin, left of the grid)'} (level "
        f"{band.level_code or 'none'}) at {crop.width_px}x{crop.height_px} px; the second is the "
        f"whole sheet at {overview.width_px}x{overview.height_px} px with this cell outlined in "
        f"red. Project levels: {', '.join(levels_known) or '(none yet)'}.",
        "\nCells of this sheet, row by row, left to right (label = level):",
    ]
    for ri in sorted(rows):
        row = sorted(rows[ri], key=lambda b: b.x0)
        lines.append(
            "- " + "; ".join(f"{b.label or '(no label)'} = {b.level_code or '?'}" for b in row)
        )
    lines.append("\nDevices in this cell (id: label, role, model, qty, [x, y, w, h] px):")
    for d in sheet.band_devices(band):
        lines.append(
            f"- {d.id}: {d.label} — {d.role}, {d.model}"
            + (f", tag {d.name}" if d.name and d.name != d.label else "")
            + f", qty {d.qty}, {crop.to_px(rx._pt_box(d.outline) if d.outline else d.bbox)}"
        )
    lines.append(
        "\nDevices of the other cells a run may end at (id: label, its cell, [x, y, w, h] px "
        "in the second image):"
    )
    for d in sheet.devices:
        if d.band is band or d.role not in ENDPOINT_ROLES:
            continue
        lines.append(
            f"- {_ref_id(d)}: {_name(d)}, {d.band.label or 'the margin'}, "
            f"{overview.to_px(rx._pt_box(d.outline) if d.outline else d.bbox)}"
        )
    lines.append("\nWire bubbles of this cell (id: code, [x, y, w, h] px; what is known):")
    for b in sheet.band_bubbles(band):
        if b.merged_into:
            continue
        if b.endpoint_source is None:
            known = "OPEN"
            if b.from_device:
                known += f": starts at {b.from_device}"
            if b.output_label:
                known += f"; the note at its end reads '{b.output_label}'"
            if b.trace_hint:
                known += f"; the trace {b.trace_hint}"
        else:
            to = b.to_device or (f"{_ref_id(b.to_ref)}" if b.to_ref else f"'{b.output_label}'")
            known = f"RESOLVED: from {b.from_device} to {to}"
        lines.append(f"- {b.id}: {b.code}, {crop.to_px(b.bbox)}, {known}")
    lines.append(
        "\nReturn level_code null, devices as an empty list and unlabelled_lines as an empty "
        "list (they are known). Return one cable for each bubble marked OPEN and for no other: "
        "from_device = the device the wire starts at, by its id above (a small unlabelled box "
        "beside a symbol belongs to that symbol); to_device = the id of the device at its other "
        "end — one of this cell (d3) or one of another cell exactly as listed (p1r3c2/d2) — "
        "when the wire runs to a device, or where its line stops just short of one and plainly "
        "heads for it; otherwise to_device null and to_label = the note printed at its end, "
        "verbatim. to_level_code = the level of the far device's cell, null for a note. Say in "
        "note what you saw."
    )
    return "\n".join(lines)


def apply_cell_answer(sheet: rx.Sheet, band: rx.Band, data: dict[str, Any]) -> None:
    """Fold one cell's answer into its open bubbles: the device each starts at (the trace's, when
    it reached one) and its far end — a device of this cell or another by its id, else the note.
    A bubble the geometry settled is never touched, and the model adds none."""
    local = {d.id: d for d in sheet.band_devices(band)}
    listed = {_ref_id(d): d for d in sheet.devices}
    asked = {b.id: b for b in open_bubbles(sheet, band)}

    def device(ref: Any) -> rx.Device | None:
        return local.get(str(ref or "")) or listed.get(str(ref or ""))

    for item in data.get("cables") or []:
        b = asked.get(str(item.get("bubble_id") or ""))
        if b is None:
            continue
        frm = local.get(b.from_device or "") or device(item.get("from_device"))
        to = device(item.get("to_device"))
        if to is frm:
            to = None
        if frm is not None:
            b.band = frm.band
            b.from_device, b.from_label = frm.id, _name(frm)
        else:
            b.from_label = item.get("from_label") or None
        if to is not None and frm is not None:
            _far(b, frm, to)
        elif to is not None:
            b.to_label, b.to_ref = _name(to), to
        elif not b.output_label:
            b.to_label = item.get("to_label") or None
            if item.get("to_level_code"):
                b.to_level_code = bx.norm_level(str(item["to_level_code"]))
        b.note = item.get("note") or None
        b.confidence = min(float(item.get("confidence") or 0.0), rx.MODEL_CONFIDENCE_CAP)
        b.endpoint_source = "model"
