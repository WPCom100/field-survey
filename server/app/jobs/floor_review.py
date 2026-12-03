"""Floor review (T237): a placed level checked against the riser and the plan by Claude.

The app's own floor check (T236, `app/src/placement/floorCheck.ts`) is arithmetic over what the
iPad holds. What it cannot do is read the drawings: which of three EBDKs of one area is the one
the riser draws at `H2NA-RP2`, what a group the riser draws with no area connects to, why the
plan prints an LR where the riser counts an SR. This job sends Claude, **area by area**:

- the riser crop of the area's cell, each symbol boxed and named (`R1`, `R2`, …);
- the plan of the area — an overview and tiles — with every pin drawn and named by its device ID;
- the level's data for the area: the riser's symbols and lines as extracted, the devices with the
  symbol each was placed from, where each stands and what the plan prints beside it, and every
  connection on them.

and asks for **findings**: what is wrong or unproven, what it sees on each drawing, how sure it
is, and the change it proposes in terms the app can apply. Nothing is written by the review; a
person accepts or dismisses each finding (D336).

`gather` reads the database and the two PDFs (read first, lock nothing — T230); `packages` builds
the crops and the data per area; `review_area` is one Claude call. CLI:
`python -m app.jobs.floor_review <project name prefix> <level> [--area NN] [--out DIR]`.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import re
import sys
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from PIL import Image, ImageDraw, ImageFont
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import claude as claude_api
from app.auth import system_user
from app.blobs import object_key
from app.ids import uuid7
from app.jobs import crops, runner
from app.models import (
    Cable,
    CableEnd,
    Device,
    DraftCable,
    DraftDevice,
    FieldHead,
    ImportBatch,
    Level,
    LibraryType,
    Placeholder,
    Project,
    ReviewItem,
    Sheet,
    User,
)
from app.storage import ObjectStore
from app.sync import SERVER_INSTALL_ID, OpIn, Push, jsonable

INF = float("inf")
RISER_PAD_PT = 60.0
RISER_GAP_PT = 150.0
RISER_PX = 2000
PLAN_PAD_PT = 150.0
PLAN_TILE_PT = 600.0
PLAN_PX = 2000
TAG_NEAR_PT = 45.0
RED, BLUE = (211, 47, 47), (25, 80, 200)

SYSTEM = """You review the installation survey setup of an ETC lighting-control system (Paradigm, \
Unison, Foundry, Echo relay panels, Sensor/Response gear) for a field survey team. A riser \
diagram was read by software into "symbols" (devices) and "lines" (cables), devices were then \
placed on the floor plan, and each placed device was tied to one riser symbol. Mistakes happen in \
every step. Your job is to check one area of one floor against the two drawings and report what \
is wrong, doubtful, missing or extra — precisely, with what you see on each drawing.

You are given, in this order: (1) the riser crop of this area's cell, with every symbol the \
software read boxed in red and labelled R1, R2, …; (2) an overview of the floor plan of the area \
and then closer tiles of it, with every placed device marked by a blue dot and its ID \
(for example 02-11); (3) the data as JSON.

Check everything:
- every device: is it tied to the right riser symbol? Where the riser draws several symbols of \
one model in the cell, use what each symbol is drawn beside and connected to, and what each \
device stands beside on the plan, to decide which is which. Does its model agree with what the \
plan prints at its pin and with the symbol?
- every connection: does the riser draw this line, with this cable code, between these two \
devices (or to this label)? Is a line the riser draws missing from the connections, or is there \
a connection the riser does not draw? Is a count (xN) respected?
- every riser symbol and line the software read: was it read right (model, name, quantity, what \
it connects)? Was something on the riser not read at all?
- groups the riser draws as one symbol for several units: what each unit should have.
- anything on the plan that contradicts the riser (a different model printed, a revision cloud, \
a device with no symbol, a symbol with no device).

Rules: report only what you can point to on a drawing or in the data; say plainly when a drawing \
is too small or unclear to decide, as its own finding of kind "unreadable". Do not repeat the \
data back. Do not report something that is consistent. Cable codes: X DMX, N network, NG network \
+ ground, U Unison/Echo, F fiber, P panic, 0-10V, 120V / 277V / 208V power feeds. A station or \
sensor's Unison run to its area's host is made by a rule, not drawn per device: do not report \
those as missing. Give each finding a confidence from 0 to 1 and the single change you propose, \
or "none" when a person must decide."""

SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["findings", "summary"],
    "properties": {
        "summary": {
            "type": "string",
            "description": "Two or three sentences: what was checked and the overall state.",
        },
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "kind",
                    "subject",
                    "statement",
                    "riser_evidence",
                    "plan_evidence",
                    "confidence",
                    "change",
                ],
                "properties": {
                    "kind": {
                        "type": "string",
                        "enum": [
                            "wrong_symbol",
                            "wrong_model",
                            "connection_wrong_end",
                            "connection_wrong_code",
                            "connection_missing",
                            "connection_extra",
                            "symbol_misread",
                            "symbol_not_read",
                            "symbol_without_device",
                            "device_without_symbol",
                            "several_units",
                            "plan_vs_riser",
                            "unreadable",
                            "other",
                        ],
                    },
                    "subject": {
                        "type": "string",
                        "description": "The device IDs, riser symbols (R…) and connection numbers (C…) this is about, comma separated.",  # noqa: E501
                    },
                    "statement": {
                        "type": "string",
                        "description": "What is wrong or doubtful, in one or two plain sentences.",
                    },
                    "riser_evidence": {
                        "type": "string",
                        "description": "What you see on the riser crop that shows it; empty if none.",  # noqa: E501
                    },
                    "plan_evidence": {
                        "type": "string",
                        "description": "What you see on the plan or in the positions that shows it; empty if none.",  # noqa: E501
                    },
                    "confidence": {"type": "number"},
                    "change": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": [
                            "action",
                            "device",
                            "symbol",
                            "connection",
                            "to_device",
                            "code",
                            "text",
                        ],
                        "properties": {
                            "action": {
                                "type": "string",
                                "enum": [
                                    "none",
                                    "tie_device_to_symbol",
                                    "move_connection_end",
                                    "add_connection",
                                    "remove_connection",
                                    "set_code",
                                    "set_model",
                                    "other",
                                ],
                            },
                            "device": {
                                "type": "string",
                                "description": "Device ID the change is on, or empty.",
                            },
                            "symbol": {
                                "type": "string",
                                "description": "Riser symbol (R…) to tie the device to, or empty.",
                            },
                            "connection": {
                                "type": "string",
                                "description": "Connection number (C…) to change, or empty.",
                            },
                            "to_device": {
                                "type": "string",
                                "description": "Device ID (or label) the connection's end should be on, or the far end of a connection to add; else empty.",  # noqa: E501
                            },
                            "code": {
                                "type": "string",
                                "description": "Cable code for add_connection / set_code; else empty.",  # noqa: E501
                            },
                            "text": {
                                "type": "string",
                                "description": "The change in words, as an instruction to the person.",  # noqa: E501
                            },
                        },
                    },
                },
            },
        },
    },
}


# ------------------------------------------------------------------ the level's data


def _area(ref: dict[str, Any] | None) -> str | None:
    m = re.search(r"(\d+)\s*$", (ref or {}).get("cell") or "")
    return m.group(1) if m else None


def _bands(values: list[float]) -> tuple[list[float], list[float]]:
    vs = sorted(values)
    widest = max((b - a for a, b in zip(vs, vs[1:], strict=False)), default=0)
    gap = max(300.0, 0.4 * widest)
    groups: list[list[float]] = [[vs[0]]]
    for v in vs[1:]:
        if v - groups[-1][-1] < gap:
            groups[-1].append(v)
        else:
            groups.append([v])
    centres = [sum(g) / len(g) for g in groups]
    return centres, [(a + b) / 2 for a, b in zip(centres, centres[1:], strict=False)]


def sheet_areas(features: dict[str, Any]) -> dict[str, tuple[float, float, float, float]]:
    """The sheet's areas as the app reads them (T235): source-sheet label digits → rectangle."""
    labels = [
        (m.group(1), b)
        for b in features.get("boundary_labels") or []
        if (m := re.search(r"(\d+)\D*$", b["text"]))
    ]
    if len(labels) < 2:
        return {}
    cx, lx = _bands([b["x"] for _, b in labels])
    cy, ly = _bands([b["y"] for _, b in labels])
    out = {}
    for digits, b in labels:
        i = min(range(len(cx)), key=lambda k: abs(cx[k] - b["x"]))
        j = min(range(len(cy)), key=lambda k: abs(cy[k] - b["y"]))
        xs, ys = [-INF, *lx, INF], [-INF, *ly, INF]
        out[digits] = (xs[i], ys[j], xs[i + 1], ys[j + 1])
    return out


@dataclass
class LevelData:
    project: Project
    level: Level
    sheet: Sheet
    plan_pdf: bytes
    riser_pdf: bytes
    levels: dict[uuid.UUID, str]
    devices: list[Device]  # every live device of the project
    drafts: dict[uuid.UUID, DraftDevice]
    draft_cables: list[DraftCable]
    cables: dict[uuid.UUID, Cable]
    ends: dict[uuid.UUID, dict[str, CableEnd]]
    placeholders: dict[uuid.UUID, str]
    types: dict[uuid.UUID, LibraryType]
    areas: dict[str, tuple[float, float, float, float]] = field(default_factory=dict)


def gather(session: Session, store: ObjectStore, project_prefix: str, level_code: str) -> LevelData:
    [project] = session.scalars(
        select(Project).where(Project.name.like(project_prefix + "%"))
    ).all()
    [level] = session.scalars(
        select(Level).where(Level.project_id == project.id, Level.level == level_code)
    ).all()
    data = _gather(session, store, project, level)
    session.expunge_all()  # plain objects from here on: nothing is held while the drawings are read
    session.rollback()
    return data


def _gather(session: Session, store: ObjectStore, project: Project, level: Level) -> LevelData:
    levels = {
        lv.id: lv for lv in session.scalars(select(Level).where(Level.project_id == project.id))
    }
    sheets = session.scalars(
        select(Sheet).where(Sheet.level_id == level.id, Sheet.deleted_at.is_(None))
    ).all()
    if not sheets:
        raise ValueError(f"level {level.level} has no plan sheet")
    sheet = next((s for s in sheets if s.kind == "display"), sheets[0])
    riser = session.scalars(
        select(ImportBatch)
        .where(
            ImportBatch.project_id == project.id,
            ImportBatch.kind == "riser",
            ImportBatch.job_state == "done",
        )
        .order_by(ImportBatch.created_at.desc())
    ).first()
    if riser is None:
        raise ValueError("the project has no riser")
    devices = list(
        session.scalars(
            select(Device).where(Device.level_id.in_(levels.keys()), Device.deleted_at.is_(None))
        )
    )
    cables = {
        c.id: c
        for c in session.scalars(
            select(Cable).where(Cable.project_id == project.id, Cable.deleted_at.is_(None))
        )
    }
    ends: dict[uuid.UUID, dict[str, CableEnd]] = {}
    for e in session.scalars(
        select(CableEnd).where(CableEnd.cable_id.in_(cables.keys()), CableEnd.deleted_at.is_(None))
    ):
        ends.setdefault(e.cable_id, {})[e.side] = e
    data = LevelData(
        project=project,
        level=level,
        sheet=sheet,
        plan_pdf=store.read(object_key(sheet.blob)),
        riser_pdf=store.read(riser.files[0]["key"]),
        levels={k: v.level for k, v in levels.items()},
        devices=devices,
        drafts={
            d.id: d
            for d in session.scalars(
                select(DraftDevice).where(
                    DraftDevice.project_id == project.id, DraftDevice.deleted_at.is_(None)
                )
            )
        },
        draft_cables=list(
            session.scalars(
                select(DraftCable).where(
                    DraftCable.project_id == project.id,
                    DraftCable.deleted_at.is_(None),
                    DraftCable.state != "rejected",
                )
            )
        ),
        cables=cables,
        ends=ends,
        placeholders={
            p.id: p.label
            for p in session.scalars(
                select(Placeholder).where(Placeholder.project_id == project.id)
            )
        },
        types={t.id: t for t in session.scalars(select(LibraryType))},
        areas=sheet_areas(sheet.features or {}),
    )
    return data


# ------------------------------------------------------------------ one area's package


@dataclass
class Package:
    area: str
    images: list[bytes]
    data: dict[str, Any]
    #: what the names in the data stand for, so a finding can be tied back to records
    devices: dict[str, uuid.UUID]
    symbols: dict[str, uuid.UUID]
    connections: dict[str, uuid.UUID]


def _font(size: int) -> Any:
    try:
        return ImageFont.truetype("DejaVuSans-Bold.ttf", size)
    except OSError:
        return ImageFont.load_default()


def _render(
    pdf: bytes, page: int, box: tuple[float, float, float, float], px: int
) -> tuple[Image.Image, float]:
    """`box` (x0, top, x1, bottom; points, y down) of 0-based `page`, its long edge `px` pixels."""
    with crops._PDFIUM:
        doc = pdfium.PdfDocument(pdf)
        try:
            p = doc[page]
            try:
                pw, ph = p.get_size()
                x0, top, x1, bottom = (
                    max(0.0, box[0]),
                    max(0.0, box[1]),
                    min(pw, box[2]),
                    min(ph, box[3]),
                )
                scale = min(crops.MAX_SCALE, px / max(x1 - x0, bottom - top, 1.0))
                img = (
                    p.render(scale=scale, crop=(x0, ph - bottom, pw - x1, top))
                    .to_pil()
                    .convert("RGB")
                )
            finally:
                p.close()
        finally:
            doc.close()
    return img, scale


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, format="PNG", optimize=True)
    return out.getvalue()


def _label(
    draw: ImageDraw.ImageDraw,
    at: tuple[float, float],
    text: str,
    colour: tuple[int, int, int],
    size: int,
) -> None:
    font = _font(size)
    l, t, r, b = draw.textbbox(at, text, font=font)  # noqa: E741
    draw.rectangle((l - 3, t - 2, r + 3, b + 2), fill=(255, 255, 255), outline=colour, width=2)
    draw.text(at, text, fill=colour, font=font)


def packages(data: LevelData, only_area: str | None = None) -> list[Package]:
    level_id = data.level.id
    mine = {
        k: d for k, d in data.drafts.items() if d.level_id == level_id and d.state != "rejected"
    }
    here = [d for d in data.devices if d.level_id == level_id and d.pin]
    by_id = {d.id: d for d in data.devices}
    tags = (data.sheet.features or {}).get("tags") or []

    def name_of(d: Device) -> str:
        # the model, not the connection text's "Equipment rack": a DIN box and a rack are told apart
        return d.panel_name or d.device or d.category or "device"

    def where(d: Device) -> str | None:
        best = None
        for a, r in data.areas.items():
            dist = math.hypot(
                max(r[0] - d.pin["x"], 0, d.pin["x"] - r[2]),
                max(r[1] - d.pin["y"], 0, d.pin["y"] - r[3]),
            )
            if best is None or dist < best[0]:
                best = (dist, a[-2:])
        return best[1] if best else None

    # a symbol's area: its riser cell — or, drawn with no cell (a group in the sheet's margin),
    # the area most of its devices stand in; one not placed at all is shown with every area
    symbol_area: dict[uuid.UUID, str | None] = {}
    for dd in mine.values():
        cell = _area(dd.source_ref)
        if cell is None:
            stands = Counter(a for d in here if d.baseline_ref_id == dd.id and (a := where(d)))
            cell = stands.most_common(1)[0][0] if stands else None
        symbol_area[dd.id] = cell

    def area_of_device(d: Device) -> str | None:
        if d.baseline_ref_id in symbol_area and symbol_area[d.baseline_ref_id]:
            return symbol_area[d.baseline_ref_id]
        return where(d)

    areas = sorted(
        {a for a in symbol_area.values() if a} | {a for d in here if (a := area_of_device(d))}
    )
    unplaced = [d for d in mine.values() if symbol_area[d.id] is None]
    out: list[Package] = []
    for area in areas:
        if only_area and area != only_area:
            continue
        symbols = sorted(
            (d for d in mine.values() if symbol_area[d.id] == area),
            key=lambda d: ((d.source_ref or {}).get("bbox") or [0, 0])[1::-1],
        )
        symbols += [d for d in unplaced if (d.source_ref or {}).get("bbox")]
        devs = sorted(
            (d for d in here if area_of_device(d) == area), key=lambda d: d.display_id or ""
        )
        if not symbols and not devs:
            continue
        sym_name = {s.id: f"R{i + 1}" for i, s in enumerate(symbols)}
        dev_ids = {d.id for d in devs}

        # --- the riser crop of the cell, its symbols boxed and named
        images: list[bytes] = []
        boxed = [
            s
            for s in symbols
            if (s.source_ref or {}).get("bbox") and (s.source_ref or {}).get("page")
        ]
        lines_here = [
            c
            for c in data.draft_cables
            if any(
                x.get("kind") == "draft_device" and x.get("id") and uuid.UUID(x["id"]) in sym_name
                for x in c.candidates or []
            )
        ]
        # the symbols of a cell can stand far apart (a rack drawn in the sheet's margin): one crop per  # noqa: E501
        # cluster, so the riser's small text stays readable
        clusters: list[tuple[int, list[DraftDevice]]] = []
        for page in sorted({int(s.source_ref["page"]) for s in boxed}):
            row = sorted(
                (s for s in boxed if int(s.source_ref["page"]) == page),
                key=lambda s: s.source_ref["bbox"][0],
            )
            group = [row[0]]
            for s in row[1:]:
                reach = max(g.source_ref["bbox"][0] + g.source_ref["bbox"][2] for g in group)
                if s.source_ref["bbox"][0] - reach > RISER_GAP_PT:
                    clusters.append((page, group))
                    group = []
                group.append(s)
            clusters.append((page, group))
        for page, group in clusters:
            bs = [s.source_ref["bbox"] for s in group]
            box = (
                min(b[0] for b in bs) - RISER_PAD_PT,
                min(b[1] for b in bs) - RISER_PAD_PT,
                max(b[0] + b[2] for b in bs) + RISER_PAD_PT,
                max(b[1] + b[3] for b in bs) + RISER_PAD_PT,
            )
            img, scale = _render(data.riser_pdf, page - 1, box, RISER_PX)
            draw = ImageDraw.Draw(img)
            x0, y0 = max(0.0, box[0]), max(0.0, box[1])
            for s in boxed:
                if int(s.source_ref["page"]) != page:
                    continue
                bx, by, bw, bh = s.source_ref["bbox"]
                rect = (
                    (bx - x0) * scale,
                    (by - y0) * scale,
                    (bx + bw - x0) * scale,
                    (by + bh - y0) * scale,
                )
                if rect[2] < 0 or rect[3] < 0 or rect[0] > img.width or rect[1] > img.height:
                    continue
                draw.rectangle(rect, outline=RED, width=3)
                _label(draw, (rect[0] + 2, max(0, rect[1] - 30)), sym_name[s.id], RED, 24)
            images.append(_png(img))
        pages = clusters

        # --- the plan: an overview of the area's pins, then tiles
        tile_of: dict[uuid.UUID, int] = {}
        if devs:
            xs, ys = [d.pin["x"] for d in devs], [d.pin["y"] for d in devs]
            whole = (
                min(xs) - PLAN_PAD_PT,
                min(ys) - PLAN_PAD_PT,
                max(xs) + PLAN_PAD_PT,
                max(ys) + PLAN_PAD_PT,
            )

            def plan(box: tuple[float, float, float, float], big: bool) -> bytes:
                img, scale = _render(data.plan_pdf, 0, box, PLAN_PX)
                draw = ImageDraw.Draw(img)
                x0, y0 = max(0.0, box[0]), max(0.0, box[1])
                for d in devs:  # noqa: B023
                    px, py = (d.pin["x"] - x0) * scale, (d.pin["y"] - y0) * scale
                    if not (0 <= px <= img.width and 0 <= py <= img.height):
                        continue
                    r = 7 if big else 4
                    draw.ellipse(
                        (px - r, py - r, px + r, py + r),
                        fill=BLUE,
                        outline=(255, 255, 255),
                        width=2,
                    )
                    _label(
                        draw,
                        (px + r + 3, py - (12 if big else 8)),
                        d.display_id or "?",
                        BLUE,
                        20 if big else 12,
                    )
                return _png(img)

            images.append(plan(whole, big=False))
            nx = max(1, math.ceil((whole[2] - whole[0]) / PLAN_TILE_PT))
            ny = max(1, math.ceil((whole[3] - whole[1]) / PLAN_TILE_PT))
            tw, th = (whole[2] - whole[0]) / nx, (whole[3] - whole[1]) / ny
            n = 0
            for j in range(ny):
                for i in range(nx):
                    box = (
                        whole[0] + i * tw - 30,
                        whole[1] + j * th - 30,
                        whole[0] + (i + 1) * tw + 30,
                        whole[1] + (j + 1) * th + 30,
                    )
                    inside = [
                        d
                        for d in devs
                        if box[0] + 30 <= d.pin["x"] <= box[2] - 30
                        and box[1] + 30 <= d.pin["y"] <= box[3] - 30
                    ]
                    if not inside or (nx == 1 and ny == 1):
                        continue
                    n += 1
                    for d in inside:
                        tile_of[d.id] = n
                    images.append(plan(box, big=True))

        # --- the data
        def printed(d: Device) -> list[str]:
            near = sorted(
                (math.hypot(t["x"] - d.pin["x"], t["y"] - d.pin["y"]), t["text"])
                for t in tags
                if math.hypot(t["x"] - d.pin["x"], t["y"] - d.pin["y"]) <= TAG_NEAR_PT
            )
            return [f"{text} ({dist:.0f} pt)" for dist, text in near[:4]]

        conn_name: dict[uuid.UUID, str] = {}
        connections = []
        for c in sorted(data.cables.values(), key=lambda c: str(c.id)):
            es = data.ends.get(c.id, {})
            if not any(e.device_id in dev_ids for e in es.values()) or c.cable == "U":
                continue

            def end(e: CableEnd | None) -> str:
                if e is None:
                    return "?"
                if e.device_id and e.device_id in by_id:
                    d = by_id[e.device_id]
                    other = "" if d.level_id == level_id else f" (Level {data.levels[d.level_id]})"
                    return f"{d.display_id} {name_of(d)}{other}"
                if e.placeholder_id:
                    return f"[{data.placeholders.get(e.placeholder_id, '?')}]"
                dd = data.drafts.get(e.draft_device_id) if e.draft_device_id else None
                return (
                    f"(not placed yet: {dd.name or dd.model}, Level {data.levels.get(dd.level_id, '?')})"  # noqa: E501
                    if dd
                    else "?"
                )

            conn_name[c.id] = f"C{len(conn_name) + 1}"
            connections.append(
                {
                    "n": conn_name[c.id],
                    "code": c.cable,
                    "from": end(es.get("A")),
                    "to": end(es.get("B")),
                    "source": c.origin,
                    "checked_against_riser": bool(c.endpoint_confirmed),
                }
            )

        def end_of_line(x: dict[str, Any] | None) -> str:
            if not x:
                return "?"
            if x.get("kind") == "draft_device" and x.get("id"):
                did = uuid.UUID(x["id"])
                if did in sym_name:  # noqa: B023
                    return sym_name[did]  # noqa: B023
                dd = data.drafts.get(did)
                return (
                    f"{dd.name or dd.model} (Level {data.levels.get(dd.level_id, '?')}, {(dd.source_ref or {}).get('cell') or 'no cell'})"  # noqa: E501
                    if dd
                    else x.get("label") or "?"
                )
            return f"[{x.get('label') or '?'}]"

        def chosen(c: DraftCable, side: str) -> dict[str, Any] | None:
            cands = [
                x
                for x in c.candidates or []
                if x.get("side") == side
                and x.get("kind") in ("draft_device", "device", "placeholder")
            ]
            picked = [x for x in cands if x.get("chosen")]
            return picked[0] if len(picked) == 1 else cands[0] if len(cands) == 1 else None

        package = {
            "level": data.level.level,
            "area": area,
            "riser_cell": next(
                (
                    (s.source_ref or {}).get("cell")
                    for s in symbols
                    if (s.source_ref or {}).get("cell")
                ),
                None,
            ),
            "riser_symbols": [
                {
                    "symbol": sym_name[s.id],
                    "model": s.model,
                    "name": s.name,
                    "units": s.qty or 1,
                    "riser_text": (s.source_ref or {}).get("label"),
                    "has_cell": bool(_area(s.source_ref)),
                }
                for s in symbols
            ],
            "riser_lines": [
                {
                    "code": c.code,
                    "from": end_of_line(chosen(c, "from")),
                    "to": end_of_line(chosen(c, "to")),
                    "riser_text_from": c.from_label,
                    "riser_text_to": c.to_label,
                    "state": c.state,
                }
                for c in sorted(lines_here, key=lambda c: str(c.id))
            ],
            "devices": [
                {
                    "id": d.display_id,
                    "model": d.device,
                    "name": d.panel_name,
                    "tied_to_symbol": sym_name.get(d.baseline_ref_id)
                    if d.baseline_ref_id
                    else None,
                    "grid": d.drawing_position,
                    "room": d.room_location,
                    "x": round(d.pin["x"]),
                    "y": round(d.pin["y"]),
                    "plan_prints_nearby": printed(d),
                    "plan_tile": tile_of.get(d.id),
                }
                for d in devs
            ],
            "connections": connections,
            "images": {
                "riser_crops": len(pages),
                "plan_overview": 1 if devs else 0,
                "plan_tiles": len(images) - len(pages) - (1 if devs else 0),
            },
        }
        out.append(
            Package(
                area,
                images,
                package,
                {d.display_id: d.id for d in devs if d.display_id},
                {v: k for k, v in sym_name.items()},
                {v: k for k, v in conn_name.items()},
            )
        )
    return out


def review_area(client: claude_api.Claude, pkg: Package) -> claude_api.Answer:
    prompt = (
        f"Level {pkg.data['level']}, area {pkg.area}. Images: {pkg.data['images']['riser_crops']} riser crop(s), then the plan overview, "  # noqa: E501
        f"then {pkg.data['images']['plan_tiles']} plan tile(s) numbered from 1 in order. Coordinates x, y are plan points (y down); 72 points "  # noqa: E501
        "are one inch on the sheet. The data:\n\n"
        + json.dumps(pkg.data, indent=1, ensure_ascii=False)
    )
    return client.extract(
        system=SYSTEM,
        prompt=prompt,
        schema=SCHEMA,
        images=pkg.images,
        label=f"floor_review:{pkg.data['level']}:{pkg.area}",
    )


# ------------------------------------------------------------------ the job (T238)

FLOOR_REVIEW_KIND = "floor_review"
LINT_ID = "floor_review"
"""The findings are `review_item(kind=lint)` rows whose subject carries this `lint_id` (as the
punch lints carry theirs): both schemas hold the kind already, so no iPad migration."""
REASON = "Floor review by Claude"


def create_review_batch(
    session: Session, *, project_id: uuid.UUID, level_id: uuid.UUID, user: User | None
) -> ImportBatch:
    """Queue a review of one level. A level with one queued or running returns that one."""
    level = session.get(Level, level_id)
    if level is None or level.project_id != project_id:
        raise runner.ImportError_(f"unknown level {level_id}")
    for b in session.scalars(
        select(ImportBatch).where(
            ImportBatch.project_id == project_id,
            ImportBatch.kind == FLOOR_REVIEW_KIND,
            ImportBatch.job_state.in_(("queued", "running")),
        )
    ):
        if (b.files or [{}])[0].get("level_id") == str(level_id):
            return b
    batch = ImportBatch(
        id=uuid7(),
        project_id=project_id,
        kind=FLOOR_REVIEW_KIND,
        files=[{"name": f"Level {level.level}", "level_id": str(level_id)}],
        job_state="queued",
        stats=None,
        created_by_id=user.id if user else None,
    )
    session.add(batch)
    session.commit()
    return batch


def resolve(pkg: Package, finding: dict[str, Any]) -> dict[str, Any]:
    """A finding with the records its names stand for: the devices, symbols and connections of its
    subject, and its change's (`device_id`, `draft_id`, `cable_id`, `to_device_id`)."""
    names = [n.strip() for n in re.split(r"[,;]", finding.get("subject") or "") if n.strip()]
    change = dict(finding.get("change") or {})

    def dev(name: str | None) -> str | None:
        key = (name or "").split(" ")[0]
        return str(pkg.devices[key]) if key in pkg.devices else None

    def one(table: dict[str, uuid.UUID], name: str | None) -> str | None:
        key = (name or "").strip()
        return str(table[key]) if key in table else None

    change["device_id"] = dev(change.get("device"))
    change["draft_id"] = one(pkg.symbols, change.get("symbol"))
    change["cable_id"] = one(pkg.connections, change.get("connection"))
    change["to_device_id"] = dev(change.get("to_device"))
    return {
        **{
            k: finding.get(k)
            for k in (
                "kind",
                "subject",
                "statement",
                "riser_evidence",
                "plan_evidence",
                "confidence",
            )
        },  # noqa: E501
        "area": pkg.area,
        "device_ids": [str(pkg.devices[n]) for n in names if n in pkg.devices],
        "cable_ids": [str(pkg.connections[n]) for n in names if n in pkg.connections],
        "change": change,
    }


def review_level(session: Session, store: ObjectStore, batch: ImportBatch) -> dict[str, Any]:
    """The job: read the level and its drawings (nothing held), ask Claude area by area, then lock
    the project and write the findings as open review items — the level's open ones from an
    earlier run closed first. Never an edit of a device or a cable."""
    if batch.kind != FLOOR_REVIEW_KIND:
        raise runner.ImportError_(f"not a floor review batch: {batch.kind}")
    level_id = uuid.UUID((batch.files or [{}])[0].get("level_id") or "")
    requester = session.get(User, batch.created_by_id) if batch.created_by_id else None
    user_id = (requester or system_user(session, "import")).id
    project_id, batch_id = batch.project_id, batch.id
    client = claude_api.Claude()
    if not client.available():
        raise runner.ImportError_("the server has no Claude API key")
    try:
        data = _gather(
            session, store, session.get(Project, project_id), session.get(Level, level_id)
        )
    except ValueError as e:
        raise runner.ImportError_(str(e)) from e
    session.commit()  # the read transaction ends here: the drawings and Claude take minutes (T230)
    findings: list[dict[str, Any]] = []
    areas: list[dict[str, Any]] = []
    for pkg in packages(data):
        try:
            answer = review_area(client, pkg)
        except claude_api.ClaudeError as e:
            raise runner.ImportError_(f"area {pkg.area}: {e}", {"claude": client.totals()}) from e
        got = [resolve(pkg, f) for f in answer.data.get("findings") or []]
        findings += got
        areas.append(
            {"area": pkg.area, "findings": len(got), "summary": answer.data.get("summary")}
        )

    session.execute(select(Project).where(Project.id == project_id).with_for_update())
    ts = datetime.now(UTC)
    ops: list[OpIn] = []

    def op(**kw: Any) -> None:
        nonlocal ts
        ts += timedelta(microseconds=1)
        ops.append(
            OpIn(
                op_id=uuid7(), project_id=project_id, user_id=user_id, install_id=SERVER_INSTALL_ID,
                client_ts=ts, change_type="Master edit", reason=REASON, **kw,
            )
        )  # fmt: skip

    # an earlier run's open findings of this level give way to this one's
    old = session.scalars(
        select(ReviewItem).where(
            ReviewItem.project_id == project_id, ReviewItem.level_id == level_id,
            ReviewItem.kind == "lint", ReviewItem.state == "open", ReviewItem.deleted_at.is_(None),
        )
    ).all()  # fmt: skip
    superseded = 0
    for item in old:
        if (item.subject or {}).get("lint_id") != LINT_ID:
            continue
        for f, now in (("resolution", {"superseded_by": str(batch_id)}), ("state", "dismissed")):
            base = session.scalar(
                select(FieldHead.op_id).where(FieldHead.entity_id == item.id, FieldHead.field == f)
            )
            op(entity_kind="review_item", entity_id=item.id, kind="set", field=f,
               was=jsonable(getattr(item, f)), now=now, base_op_id=base)  # fmt: skip
        superseded += 1
    for f in sorted(findings, key=lambda f: -(f.get("confidence") or 0)):
        eid = uuid7()
        target = (
            ("device", f["device_ids"][0]) if f["device_ids"]
            else ("cable", f["cable_ids"][0]) if f["cable_ids"]
            else ("level", str(level_id))
        )  # fmt: skip
        subject = {
            "entity_kind": target[0],
            "entity_id": target[1],
            "field": LINT_ID,
            "lint_id": LINT_ID,
            "level_id": str(level_id),
        }  # noqa: E501
        op(entity_kind="review_item", entity_id=eid, kind="create", payload=jsonable({
            "id": eid, "project_id": project_id, "level_id": level_id, "kind": "lint", "subject": subject,  # noqa: E501
            "candidates": [{**f, "batch_id": str(batch_id)}], "state": "open",
        }))  # fmt: skip
    if ops:
        out = Push(session, runner._Body(project_id), trusted=True).run(ops)
        bad = [r for r in out.results if r.outcome != "applied"]
        if bad:
            raise runner.ImportError_(
                f"{len(bad)} ops did not apply: {bad[0].op_id} {bad[0].outcome}"
            )
    return {
        "level": data.level.level,
        "areas": areas,
        "findings": len(findings),
        "by_kind": dict(Counter(f["kind"] for f in findings)),
        "superseded": superseded,
        "claude": client.totals(),
    }


def run_queued(
    session_factory: runner.SessionFactory, store: ObjectStore, limit: int = 1
) -> list[str]:
    """Worker tick: run up to `limit` queued floor reviews, oldest first."""
    return runner.run_queued(
        session_factory, store, limit, kinds=(FLOOR_REVIEW_KIND,), job=review_level
    )


# ------------------------------------------------------------------- CLI


def main(argv: list[str] | None = None) -> int:
    from app.db import SessionLocal
    from app.storage import get_object_store

    ap = argparse.ArgumentParser(prog="python -m app.jobs.floor_review")
    ap.add_argument("project")
    ap.add_argument("level")
    ap.add_argument("--area")
    ap.add_argument("--out", help="write each area's images and data here, and the answers")
    ap.add_argument("--no-call", action="store_true", help="build the packages only")
    args = ap.parse_args(argv)
    with SessionLocal() as session:
        data = gather(session, get_object_store(), args.project, args.level)
    pkgs = packages(data, args.area)
    out = Path(args.out) if args.out else None
    client = claude_api.Claude()
    for pkg in pkgs:
        print(
            f"== area {pkg.area}: {len(pkg.data['riser_symbols'])} symbols, {len(pkg.data['devices'])} devices, "  # noqa: E501
            f"{len(pkg.data['connections'])} connections, {len(pkg.images)} images ({sum(map(len, pkg.images)) // 1024} KB)",  # noqa: E501
            flush=True,
        )
        if out:
            out.mkdir(parents=True, exist_ok=True)
            for k, img in enumerate(pkg.images):
                (out / f"{args.level}-{pkg.area}-{k}.png").write_bytes(img)
            (out / f"{args.level}-{pkg.area}.json").write_text(
                json.dumps(pkg.data, indent=1, ensure_ascii=False), encoding="utf-8"
            )
        if args.no_call:
            continue
        answer = review_area(client, pkg)
        if out:
            (out / f"{args.level}-{pkg.area}-answer.json").write_text(
                json.dumps(answer.data, indent=1, ensure_ascii=False), encoding="utf-8"
            )
        print("   summary:", answer.data.get("summary"))
        for f in answer.data.get("findings", []):
            print(f"   [{f['kind']} {f['confidence']:.2f}] {f['subject']}: {f['statement']}")
            print(
                f"       riser: {f['riser_evidence']}\n       plan: {f['plan_evidence']}\n       change: {f['change']['action']} — {f['change']['text']}"  # noqa: E501
            )
    print(json.dumps(client.totals()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
