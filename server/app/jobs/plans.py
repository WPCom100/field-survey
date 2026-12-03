"""Plan sheets job (T45, PLAN §7.4, D29, D100): a display sheet (the level's composite) or
source sheets uploaded for a level become `sheet` records with their grid calibration and text
pass, delivered to iPads as ops.

    POST /imports (kind=plans, level_id, sheet_kind, file) → import_batch("queued")
    worker: run_queued() → analyse (app.jobs.plan_analysis) → blobs + ops → done | skipped | failed
    python -m app.jobs.plans <project_id> <level_id> <sheet.pdf> [--kind display|source]
        [--user NAME]
    python -m app.jobs.plans retag <project_id> [--user NAME]      re-read the tags (T140)
    python -m app.jobs.plans rasterise <project_id> [--user NAME]  heavy stored sheets (T141)

One batch is one PDF. A **display** sheet is its first page: the PDF is rewritten with the
"Source sheet boundaries" optional-content group off (D100) and stored as the sheet's blob, the
level's `display_sheet_id` is set to the new sheet (the previous display sheet, if any, is
soft-deleted — pins placed on it keep its id and show as "elsewhere" until moved, see TASKS), and
the boundaries are kept in `sheet.features`. A display sheet drawing more than
`plan_raster.RASTER_MIN_OBJECTS` page objects is **rasterised** (T141, D233, D242): the sheet's
blob is a one-page image PDF of the same CropBox, and the vector PDF is kept beside it as
`features.raster.vector_blob`, which the text pass, `retag` and the floor PDF read. A **source**
PDF gives one `sheet` per page, all on the same blob, text pass only. The same file (SHA-256) for
the same level and kind is not imported twice (`skipped`). Room codes and tags are read with the
project's `vocab(room_code_pattern)` / `vocab(tag_pattern)` rows (T79, D240; none = the Tower's
built-in patterns); a pattern that does not compile is skipped and listed in the batch's
`bad_patterns`. The tags also keep every device type the sheet prints beside a device — a model
or alias of the app library's types (T140, D234; one library, T196). `retag` re-reads the tags of
a project's live sheets from their stored PDFs after the tag pass or the library changes (the
same file is never uploaded twice, and a replaced display sheet leaves its pins behind until
T77): one `set` of `features` per sheet whose tags changed, only `tags` replaced in it.
`rasterise` does for the display sheets already stored what an upload now does (T141): a heavy
one gets the raster as its blob and `features.raster`, through ops, so the iPads download the new
sheet; pins stay put. Everything is one transaction through the ordinary apply loop (`Push`,
trusted, the requesting user); a failure leaves the project as it was.

An upload is read **before** that transaction, not inside it (T230): the job looks up what the
reading needs, ends its read transaction, runs the text pass and the raster with no transaction
open and no lock held (each in a process of its own for a large file, `plan_stage`), and only
then locks the project and writes the blobs and the ops. The Level 01 composite of IAH (5.84
million page objects) took half an hour to read; while the job held the project's row lock for
all of it, every commit of a row that names the project waited.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import re
import sys
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import vocab
from app.auth import system_user, upsert_user
from app.blobs import object_key
from app.ids import uuid7
from app.jobs import plan_analysis, plan_raster, plan_stage, runner
from app.models import (
    Blob,
    DraftDevice,
    FieldHead,
    ImportBatch,
    Level,
    LibraryType,
    Project,
    Sheet,
    User,
    Vocab,
)
from app.storage import ObjectStore
from app.sync import SERVER_INSTALL_ID, OpIn, Push, jsonable

log = logging.getLogger("jobs")

PLANS_KIND = "plans"
PDF_MIME = "application/pdf"
CHANGE_TYPE = "Master edit"
REASON = "Plan sheet upload"
RETAG_REASON = "Plan sheet tags re-read"
RASTER_REASON = "Plan sheet rasterised"


def _event(event: str, **data: Any) -> None:
    log.info(json.dumps({"event": event, **data}, default=str))


# ----------------------------------------------------------------- batches


def create_sheet_batch(
    session: Session,
    store: ObjectStore,
    *,
    project_id: uuid.UUID,
    level_id: uuid.UUID,
    sheet_kind: str,
    filename: str,
    data: bytes,
    user: User | None,
) -> ImportBatch:
    """Store the PDF and queue the job. Commits. Raises `runner.ImportError_` on a bad request."""
    if sheet_kind not in vocab.SHEET_KIND:
        raise runner.ImportError_(f"sheet_kind must be one of {', '.join(vocab.SHEET_KIND)}")
    level = session.get(Level, level_id)
    if level is None or level.project_id != project_id or level.deleted_at is not None:
        raise runner.ImportError_(f"unknown level {level_id} in project {project_id}")
    if not data.startswith(b"%PDF"):
        raise runner.ImportError_("not a PDF")
    try:
        pages = plan_analysis.page_count(data)
    except Exception as e:  # noqa: BLE001 - any parser failure is "not a readable PDF"
        raise runner.ImportError_(f"the PDF could not be read: {e}") from e
    if pages == 0:
        raise runner.ImportError_("the PDF has no pages")
    return runner.create_batch(
        session,
        store,
        project_id=project_id,
        kind=PLANS_KIND,
        filename=filename or "sheet.pdf",
        data=data,
        user=user,
        mime=PDF_MIME,
        extra={"level_id": str(level_id), "sheet_kind": sheet_kind, "pages": pages},
    )


# --------------------------------------------------------------- the job


class _Ops:
    """Trusted ops stamped by the requesting user from the server's install (as D127 does)."""

    def __init__(self, project_id: uuid.UUID, user_id: uuid.UUID, reason: str = REASON):
        self.project_id = project_id
        self.user_id = user_id
        self.reason = reason
        self.ts = datetime.now(UTC)
        self.ops: list[OpIn] = []

    def _op(self, **kw: Any) -> OpIn:
        self.ts += timedelta(microseconds=1)
        op = OpIn(
            op_id=uuid7(),
            project_id=self.project_id,
            user_id=self.user_id,
            install_id=SERVER_INSTALL_ID,
            client_ts=self.ts,
            change_type=CHANGE_TYPE,
            reason=self.reason,
            **kw,
        )
        self.ops.append(op)
        return op

    def create(self, entity_kind: str, payload: dict[str, Any]) -> uuid.UUID:
        eid = payload.get("id") or uuid7()
        self._op(
            entity_kind=entity_kind,
            entity_id=eid,
            kind="create",
            payload=jsonable({"id": eid, **payload}),
        )
        return eid

    def set(
        self,
        entity_kind: str,
        entity_id: uuid.UUID,
        field: str,
        was: Any,
        now: Any,
        base: uuid.UUID | None,
    ) -> None:
        self._op(
            entity_kind=entity_kind,
            entity_id=entity_id,
            kind="set",
            field=field,
            was=jsonable(was),
            now=jsonable(now),
            base_op_id=base,
        )

    def delete(
        self, entity_kind: str, entity_id: uuid.UUID, base: uuid.UUID | None, reason: str
    ) -> None:
        op = self._op(entity_kind=entity_kind, entity_id=entity_id, kind="delete", base_op_id=base)
        op.reason = reason


class _Body:
    since: int | None = None

    def __init__(self, project_id: uuid.UUID):
        self.project_id = project_id


def _head(session: Session, entity_id: uuid.UUID, field: str) -> uuid.UUID | None:
    return session.scalar(
        select(FieldHead.op_id).where(FieldHead.entity_id == entity_id, FieldHead.field == field)
    )


def _blob_row(session: Session, sha: str, size: int) -> bool:
    """The `blob` row of bytes already in the object store; False when it was there."""
    if session.get(Blob, sha) is not None:
        return False
    session.add(
        Blob(
            sha256=sha,
            size=size,
            mime=PDF_MIME,
            width=None,
            height=None,
            upload_state="complete",
            chunks_received=[],
        )
    )
    session.flush()
    return True


def _store_blob(session: Session, store: ObjectStore, data: bytes) -> tuple[str, bool]:
    sha = hashlib.sha256(data).hexdigest()
    if session.get(Blob, sha) is not None:
        return sha, False
    store.put_file(object_key(sha), io.BytesIO(data), PDF_MIME)
    return sha, _blob_row(session, sha, len(data))


@dataclass
class DisplayRaster:
    """What `raster_display` made of a display sheet: the raster PDF (None = keep the vector
    sheet) and the batch stats."""

    pdf: bytes | None
    stats: dict[str, Any]
    dpi: float = 0.0
    objects: int = 0

    def feature(self, vector_sha: str) -> dict[str, Any]:
        """`sheet.features.raster`: where the vector original is, and how the raster was made."""
        return {"vector_blob": vector_sha, "dpi": round(self.dpi, 1), "objects": self.objects}


def raster_display(display: bytes) -> DisplayRaster:
    """The display sheet rasterised when it draws more than `RASTER_MIN_OBJECTS` page objects
    (T141, D242). A PDF pdfium cannot count or render keeps its vector sheet (the text pass
    already read it); the stats say why."""
    try:
        parts = plan_raster.PageParts(display)  # the page one placed sheet at a time (T230)
        objects = parts.measure()
    except (pdfium.PdfiumError, OSError, ValueError) as e:
        return DisplayRaster(None, {"objects": None, "raster": None, "raster_error": str(e)})
    if objects <= plan_raster.RASTER_MIN_OBJECTS:
        return DisplayRaster(None, {"objects": objects, "raster": None}, objects=objects)
    try:
        r = plan_raster.rasterise(display, parts=parts)
    except (pdfium.PdfiumError, OSError, ValueError) as e:
        log.warning(json.dumps({"event": "plans_raster_failed", "error": str(e)}))
        return DisplayRaster(
            None, {"objects": objects, "raster": None, "raster_error": str(e)}, objects=objects
        )
    stats = {
        "objects": objects,
        "raster": {
            "dpi": round(r.dpi, 1),
            "px": [r.width_px, r.height_px],
            "tiles": r.tiles,
            "bytes": len(r.pdf),
            "vector_bytes": len(display),
            "parts": len(parts.pages),
        },
    }
    return DisplayRaster(r.pdf, stats, r.dpi, objects)


@dataclass
class _Read:
    """One page of an upload as read before anything is written: the text pass and, for a
    display sheet, the PDF the iPad shows with its raster."""

    analysis: plan_analysis.SheetAnalysis
    display: bytes | None = None
    raster: DisplayRaster | None = None


def _stage[T](what: str, fn: Callable[..., T], data: bytes, *args: Any, **kwargs: Any) -> T:
    """A heavy stage (`plan_stage.run`); the child dying is the batch's failure, with a reason
    the iPad shows, never the worker's."""
    try:
        return plan_stage.run(fn, data, *args, **kwargs)
    except plan_stage.StageDied as e:
        log.error(json.dumps({"event": "plans_stage_died", "stage": what, "bytes": len(data)}))
        raise runner.ImportError_(
            f"the server ran out of memory on this sheet ({what}); "
            "upload it as a smaller or flattened PDF"
        ) from e


def read_sheets(
    data: bytes,
    sheet_kind: str,
    patterns: plan_analysis.Patterns,
    names: frozenset[str],
) -> list[_Read]:
    """The heavy part of an upload, over the PDF's bytes alone — no database, no object store,
    so the job runs it with no transaction open (T230)."""
    pages = range(1) if sheet_kind == "display" else range(plan_analysis.page_count(data))
    out: list[_Read] = []
    for i in pages:
        try:
            a = _stage(
                "text pass",
                plan_analysis.analyse_sheet,
                data,
                i,
                boundaries=sheet_kind == "display",
                patterns=patterns,
                names=names,
            )
        except plan_analysis.SheetTooLarge as e:
            raise runner.ImportError_(str(e)) from e
        if sheet_kind != "display":
            out.append(_Read(a))
            continue
        display = a.display_pdf or data
        a.display_pdf = None  # held once, as `display`
        out.append(_Read(a, display, _stage("raster", raster_display, display)))
    return out


PATTERN_LISTS = ("room_code_pattern", "tag_pattern")


def project_patterns(
    session: Session, project_id: uuid.UUID
) -> tuple[plan_analysis.Patterns, dict[str, str], list[dict[str, str]]]:
    """The project's room-code and tag patterns (T79, D240): its live `vocab` rows of each list,
    drafts included (usable at once, D43), rejected ones not. A list with no rows reads as the
    Tower's built-in patterns. Returns the patterns, where each list came from (`project` /
    `default`) and the patterns that did not compile."""
    rows = session.scalars(
        select(Vocab)
        .where(
            Vocab.project_id == project_id,
            Vocab.list.in_(PATTERN_LISTS),
            Vocab.deleted_at.is_(None),
            Vocab.state != "rejected",
        )
        .order_by(Vocab.id)
    )
    values: dict[str, list[str]] = {k: [] for k in PATTERN_LISTS}
    for v in rows:
        if v.value.strip():
            values[v.list].append(v.value.strip())
    rooms = values["room_code_pattern"] or plan_analysis.DEFAULT_ROOM_CODE_PATTERNS
    tags = values["tag_pattern"] or plan_analysis.DEFAULT_TAG_PATTERNS
    patterns, bad = plan_analysis.compile_patterns(rooms, tags)
    source = {k: "project" if values[k] else "default" for k in PATTERN_LISTS}
    return patterns, source, bad


def library_names(session: Session) -> frozenset[str]:
    """The device names the text pass reads as printed types (T140, D234): the models and aliases
    of the app library's live types (the one library, T196, D287 (1)), rejected types left out."""
    rows = session.execute(
        select(LibraryType.model, LibraryType.aliases).where(
            LibraryType.project_id.is_(None),
            LibraryType.deleted_at.is_(None),
            LibraryType.state != "rejected",
        )
    ).all()
    return plan_analysis.name_keys((r.model, r.aliases) for r in rows)


UNIT_RANGE_RE = re.compile(r"^([A-Z]+)(\d+)-([A-Z]+)?(\d+)$")


def unit_names(tag: str | None) -> list[str]:
    """The names of the units one riser symbol stands for, from the tag the riser prints on it
    (`source_ref.tag`, T220): `A15`, a list `B5-B6,B8`, a range `B9-B13` (every number between).
    The app's `unitNames` is the same reading (T239, D338)."""
    out: list[str] = []
    for part in (x.strip().upper() for x in (tag or "").split(",")):
        if not part:
            continue
        m = UNIT_RANGE_RE.match(part)
        if m and m.group(3) in (None, m.group(1)) and 0 <= int(m.group(4)) - int(m.group(2)) < 100:
            out += [f"{m.group(1)}{n}" for n in range(int(m.group(2)), int(m.group(4)) + 1)]
        else:
            out.append(part)
    return list(dict.fromkeys(out))


def project_unit_names(session: Session, project_id: uuid.UUID) -> frozenset[str]:
    """What the project's riser names its symbols' units (a Foundry panel's `B11`): the text pass
    keeps these words as tags too, so a unit can be told by the name the plan prints at it."""
    refs = session.scalars(
        select(DraftDevice.source_ref).where(
            DraftDevice.project_id == project_id,
            DraftDevice.deleted_at.is_(None),
            DraftDevice.state != "rejected",
        )
    )
    return frozenset(
        "".join(n.split())
        for ref in refs
        for n in unit_names((ref or {}).get("tag") if isinstance(ref, dict) else None)
        if len(n) >= 2 and any(c.isalpha() for c in n) and any(c.isdigit() for c in n)
    )


def import_sheets(session: Session, store: ObjectStore, batch: ImportBatch) -> dict[str, Any]:
    """Apply one queued plans batch; returns its stats. Three steps (T230): what the reading
    needs is looked up and that read transaction ended; the sheet is read with nothing held
    (`read_sheets`); then the project is locked and everything is written in the caller's
    transaction, which the caller commits."""
    if batch.kind != PLANS_KIND:
        raise runner.ImportError_(f"not a plans batch: {batch.kind}")
    files = batch.files or []
    if not files:
        raise runner.ImportError_("batch has no file")
    entry = files[0]
    batch_id, project_id = batch.id, batch.project_id
    if session.get(Project, project_id) is None:
        raise runner.ImportError_(f"unknown project {project_id}")
    level_id = uuid.UUID(str(entry.get("level_id")))
    sheet_kind = str(entry.get("sheet_kind") or "display")
    level = session.get(Level, level_id)
    if level is None or level.project_id != project_id:
        raise runner.ImportError_(f"unknown level {level_id}")

    earlier = session.scalars(
        select(ImportBatch).where(
            ImportBatch.project_id == project_id,
            ImportBatch.id != batch_id,
            ImportBatch.kind == PLANS_KIND,
            ImportBatch.job_state == "done",
        )
    ).all()
    for b in earlier:
        for f in b.files or []:
            if (
                f.get("sha256") == entry.get("sha256")
                and f.get("level_id") == entry.get("level_id")
                and f.get("sheet_kind") == sheet_kind
            ):
                return {"skipped": "already imported", "earlier_batch": str(b.id)}

    try:
        data = store.read(entry["key"])
    except KeyError as e:
        raise runner.ImportError_(f"file {entry.get('key')} is not in the object store") from e

    requester = session.get(User, batch.created_by_id) if batch.created_by_id else None
    user_id = (requester or system_user(session, "import")).id
    patterns, pattern_source, bad_patterns = project_patterns(session, project_id)
    names = library_names(session) | project_unit_names(session, project_id)
    title = Path(str(entry.get("name") or "sheet.pdf")).stem
    # Nothing is written yet (a new system user aside, which is kept): the read transaction ends
    # here, so no lock and no transaction is held while the sheet is read.
    session.commit()

    read = read_sheets(data, sheet_kind, patterns, names)

    # The bytes go to the object store before the lock as well (tens of megabytes to R2):
    # content-addressed, so a second put of the same bytes changes nothing.
    sizes: dict[str, int] = {}

    def put(pdf: bytes) -> str:
        sha = hashlib.sha256(pdf).hexdigest()
        if sha not in sizes:
            store.put_file(object_key(sha), io.BytesIO(pdf), PDF_MIME)
            sizes[sha] = len(pdf)
        return sha

    source_sha = put(data) if sheet_kind != "display" else None
    placed: list[tuple[str, str | None]] = []  # per display page: its PDF, its raster
    for r in read:
        if sheet_kind == "display":
            assert r.display is not None and r.raster is not None
            placed.append((put(r.display), put(r.raster.pdf) if r.raster.pdf else None))

    # From here on one transaction, under the project's lock (the one `Push` takes): the level
    # as it is now, the blob rows and the ops.
    project = session.scalars(
        select(Project).where(Project.id == project_id).with_for_update()
    ).first()
    if project is None:
        raise runner.ImportError_(f"unknown project {project_id}")
    level = session.get(Level, level_id)
    if level is None or level.project_id != project.id:
        raise runner.ImportError_(f"unknown level {level_id}")
    ops = _Ops(project.id, user_id)
    sheets: list[dict[str, Any]] = []
    blobs_stored = 0
    for k, r in enumerate(read):
        a = r.analysis
        features = a.features
        raster_stats: dict[str, Any] = {}
        if sheet_kind == "display":
            assert r.raster is not None
            raster_stats = r.raster.stats
            sha, raster_sha = placed[k]
            blobs_stored += int(_blob_row(session, sha, sizes[sha]))
            if raster_sha is not None:  # the raster is the sheet's blob, the vector beside it
                features = {**features, "raster": r.raster.feature(sha)}
                sha = raster_sha
                blobs_stored += int(_blob_row(session, sha, sizes[sha]))
        else:
            assert source_sha is not None
            sha = source_sha
            blobs_stored += int(_blob_row(session, sha, sizes[sha]))
        sheet_id = ops.create(
            "sheet",
            {
                "level_id": level.id,
                "kind": sheet_kind,
                "blob": sha,
                "page": a.page,
                "title": title if len(read) == 1 else f"{title} p.{a.page}",
                "width_pt": round(a.width_pt, 2),
                "height_pt": round(a.height_pt, 2),
                "grid_sets": a.grid_sets,
                "features": features,
                "revision": None,
            },
        )
        sheets.append(
            {
                "id": str(sheet_id),
                "page": a.page,
                **a.stats,
                **raster_stats,
                "residuals": [s["residual"] for s in a.grid_sets],
            }
        )

    if sheet_kind == "display":
        old = level.display_sheet_id
        ops.set(
            "level",
            level.id,
            "display_sheet_id",
            old,
            uuid.UUID(sheets[0]["id"]),
            _head(session, level.id, "display_sheet_id"),
        )
        if old is not None:
            old_sheet = session.get(Sheet, old)
            if old_sheet is not None and old_sheet.deleted_at is None:
                ops.delete(
                    "sheet",
                    old,
                    _head(session, old, "deleted_at"),
                    "Replaced by a new display sheet",
                )

    push = Push(session, _Body(project.id), trusted=True)
    out = push.run(ops.ops)
    not_applied = [r for r in out.results if r.outcome != "applied"]
    if not_applied:
        raise runner.ImportError_(
            f"{len(not_applied)} ops did not apply: "
            + ", ".join(f"{r.op_id} {r.outcome}" for r in not_applied[:5])
        )
    stats = {
        "level": level.level,
        "sheet_kind": sheet_kind,
        "sheets": sheets,
        "grid_sets": sum(s["grid_sets"] for s in sheets),
        "auto_sets": sum(s["auto_sets"] for s in sheets),
        "blobs_stored": blobs_stored,
        "patterns": pattern_source,
        "bad_patterns": bad_patterns,
        "ops": len(ops.ops),
        "last_server_seq": push.seq,
    }
    _event(
        "plans_applied",
        batch=str(batch_id),
        project=str(project.id),
        level=level.level,
        kind=sheet_kind,
        sheets=len(sheets),
        auto_sets=stats["auto_sets"],
        bad_patterns=len(bad_patterns),
    )
    return stats


def retag_sheets(
    session: Session, store: ObjectStore, project_id: uuid.UUID, user_id: uuid.UUID
) -> dict[str, Any]:
    """Re-read the tags of the project's live sheets from their stored PDFs (the vector original
    of a rasterised sheet, T141) with its patterns and library (T140): a sheet whose tags changed
    gets one `set` of `features` with only `tags` replaced (rooms, bubbles and boundaries as
    stored), through the ordinary apply loop; the caller commits. Returns what changed per sheet."""
    patterns, _, bad_patterns = project_patterns(session, project_id)
    names = library_names(session) | project_unit_names(session, project_id)
    sheets = session.scalars(
        select(Sheet)
        .join(Level, Level.id == Sheet.level_id)
        .where(
            Level.project_id == project_id,
            Sheet.deleted_at.is_(None),
            Sheet.blob.is_not(None),
        )
        .order_by(Sheet.blob, Sheet.page)
    ).all()
    ops = _Ops(project_id, user_id, RETAG_REASON)
    out: list[dict[str, Any]] = []
    data, data_sha = b"", None
    for sheet in sheets:
        vector = plan_raster.vector_blob(sheet.blob, sheet.features)
        if vector != data_sha:  # one PDF in memory at a time; a source PDF's pages share it
            data, data_sha = store.read(object_key(vector)), vector
        tags = plan_analysis.sheet_tags(data, (sheet.page or 1) - 1, patterns=patterns, names=names)
        old = dict(sheet.features or {})
        before = old.get("tags") or []
        if before == tags:
            continue
        ops.set(
            "sheet",
            sheet.id,
            "features",
            old,
            {**old, "tags": tags},
            _head(session, sheet.id, "features"),
        )
        out.append(
            {"id": str(sheet.id), "title": sheet.title, "before": len(before), "after": len(tags)}
        )
    seq = None
    if ops.ops:
        push = Push(session, _Body(project_id), trusted=True)
        res = push.run(ops.ops)
        not_applied = [r for r in res.results if r.outcome != "applied"]
        if not_applied:
            raise runner.ImportError_(
                f"{len(not_applied)} ops did not apply: "
                + ", ".join(f"{r.op_id} {r.outcome}" for r in not_applied[:5])
            )
        seq = push.seq
    _event("plans_retagged", project=str(project_id), sheets=len(sheets), changed=len(out))
    return {
        "sheets": len(sheets),
        "changed": out,
        "bad_patterns": bad_patterns,
        "last_server_seq": seq,
    }


def rasterise_sheets(
    session: Session, store: ObjectStore, project_id: uuid.UUID, user_id: uuid.UUID
) -> dict[str, Any]:
    """Rasterise the project's live display sheets stored before T141 that draw more than
    `RASTER_MIN_OBJECTS` page objects: per sheet a `set` of `blob` (the raster) and of
    `features` (`raster` added, with the old blob as `vector_blob`), through the ordinary apply
    loop; the caller commits. A sheet already rasterised is left alone, so a second run changes
    nothing."""
    sheets = session.scalars(
        select(Sheet)
        .join(Level, Level.id == Sheet.level_id)
        .where(
            Level.project_id == project_id,
            Sheet.kind == "display",
            Sheet.deleted_at.is_(None),
            Sheet.blob.is_not(None),
        )
        .order_by(Level.floor_order, Sheet.id)
    ).all()
    ops = _Ops(project_id, user_id, RASTER_REASON)
    done: list[dict[str, Any]] = []
    kept: list[dict[str, Any]] = []
    for sheet in sheets:
        old = dict(sheet.features or {})
        if old.get("raster"):
            continue
        assert sheet.blob is not None
        r = raster_display(store.read(object_key(sheet.blob)))
        row = {"id": str(sheet.id), "title": sheet.title, **r.stats}
        if r.pdf is None:
            kept.append(row)
            continue
        sha, _ = _store_blob(session, store, r.pdf)
        ops.set("sheet", sheet.id, "blob", sheet.blob, sha, _head(session, sheet.id, "blob"))
        ops.set(
            "sheet",
            sheet.id,
            "features",
            old,
            {**old, "raster": r.feature(sheet.blob)},
            _head(session, sheet.id, "features"),
        )
        done.append(row)
    seq = None
    if ops.ops:
        push = Push(session, _Body(project_id), trusted=True)
        res = push.run(ops.ops)
        not_applied = [r for r in res.results if r.outcome != "applied"]
        if not_applied:
            raise runner.ImportError_(
                f"{len(not_applied)} ops did not apply: "
                + ", ".join(f"{r.op_id} {r.outcome}" for r in not_applied[:5])
            )
        seq = push.seq
    _event("plans_rasterised", project=str(project_id), sheets=len(sheets), rasterised=len(done))
    return {"sheets": len(sheets), "rasterised": done, "kept": kept, "last_server_seq": seq}


def run_queued(
    session_factory: runner.SessionFactory, store: ObjectStore, limit: int = 1
) -> list[str]:
    """Worker tick: run up to `limit` queued plans batches, oldest first."""
    return runner.run_queued(session_factory, store, limit, kinds=(PLANS_KIND,), job=import_sheets)


# ------------------------------------------------------------------- CLI


def main(argv: list[str] | None = None) -> int:
    from app.db import SessionLocal
    from app.storage import get_object_store

    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["retag"]:
        return _project_main("retag", retag_sheets, argv[1:])
    if argv[:1] == ["rasterise"]:
        return _project_main("rasterise", rasterise_sheets, argv[1:])
    parser = argparse.ArgumentParser(prog="python -m app.jobs.plans")
    parser.add_argument("project_id", type=uuid.UUID)
    parser.add_argument("level_id", type=uuid.UUID)
    parser.add_argument("pdf", help="path to the sheet PDF")
    parser.add_argument("--kind", default="display", choices=vocab.SHEET_KIND)
    parser.add_argument("--user", default=None, help="team name to record as the uploader")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    data = Path(args.pdf).read_bytes()
    store = get_object_store()
    with SessionLocal() as s:
        user = upsert_user(s, args.user) if args.user else None
        try:
            batch = create_sheet_batch(
                s,
                store,
                project_id=args.project_id,
                level_id=args.level_id,
                sheet_kind=args.kind,
                filename=Path(args.pdf).name,
                data=data,
                user=user,
            )
        except runner.ImportError_ as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
    state = runner.run_batch(SessionLocal, store, batch.id, job=import_sheets)
    with SessionLocal() as s:
        print(json.dumps(runner.batch_out(s.get(ImportBatch, batch.id)), indent=2, default=str))
    return 0 if state in ("done", "skipped") else 1


def _project_main(
    command: str,
    job: Callable[[Session, ObjectStore, uuid.UUID, uuid.UUID], dict[str, Any]],
    argv: list[str],
) -> int:
    from app.db import SessionLocal
    from app.storage import get_object_store

    parser = argparse.ArgumentParser(prog=f"python -m app.jobs.plans {command}")
    parser.add_argument("project_id", type=uuid.UUID)
    parser.add_argument("--user", default=None, help="team name to record on the ops")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    store = get_object_store()
    with SessionLocal() as s:
        user = upsert_user(s, args.user) if args.user else system_user(s, "import")
        try:
            out = job(s, store, args.project_id, user.id)
        except runner.ImportError_ as e:
            s.rollback()
            print(f"error: {e}", file=sys.stderr)
            return 2
        s.commit()
    print(json.dumps(out, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
