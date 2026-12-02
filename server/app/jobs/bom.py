"""BOM extraction job (T42, PLAN §7.2, D5, D12, D28): a BOM PDF uploaded to a project becomes
`draft_device` rows (proposed, with candidates, accessories and `source_ref`) delivered to
iPads as ops, and a list of excluded lines in the batch stats.

    POST /imports (kind=bom, file) → import_batch("queued")
    worker: run_queued() → extract (app.jobs.bom_extract, app.ocr) → ops → done | skipped | failed
    python -m app.jobs.bom <project_id> <bom.pdf> [--user NAME]

The same file (SHA-256) for the same project is not extracted twice (`skipped`). Everything is
one transaction through the ordinary apply loop (`Push`, trusted, the requesting user); a
failure — including a page that needs OCR on a server without tesseract — leaves the project as
it was and the batch `failed` with the reason. Nothing here decides anything: every draft waits
for the per-level review (T44), pooled and conflicting ones flagged (D11, D28).
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import ocr
from app.auth import system_user, upsert_user
from app.ids import uuid7
from app.jobs import bom_extract, reconcile, runner
from app.models import (
    DraftDevice,
    FieldHead,
    ImportBatch,
    Level,
    LibraryType,
    Op,
    Project,
    User,
    Vocab,
)
from app.storage import ObjectStore
from app.sync import SERVER_INSTALL_ID, OpIn, Push, jsonable

log = logging.getLogger("jobs")

BOM_KIND = "bom"
PDF_MIME = "application/pdf"
CHANGE_TYPE = "Master edit"
REASON = "BOM extraction"


def _event(event: str, **data: Any) -> None:
    log.info(json.dumps({"event": event, **data}, default=str))


# ----------------------------------------------------------------- batches


def create_bom_batch(
    session: Session,
    store: ObjectStore,
    *,
    project_id: uuid.UUID,
    filename: str,
    data: bytes,
    user: User | None,
) -> ImportBatch:
    """Store the PDF and queue the job. Commits. Raises `runner.ImportError_` on a bad request."""
    if session.get(Project, project_id) is None:
        raise runner.ImportError_(f"unknown project {project_id}")
    if not data.startswith(b"%PDF"):
        raise runner.ImportError_("not a PDF")
    try:
        pages = bom_extract.page_count(data)
    except Exception as e:  # noqa: BLE001 - any parser failure is "not a readable PDF"
        raise runner.ImportError_(f"the PDF could not be read: {e}") from e
    if pages == 0:
        raise runner.ImportError_("the PDF has no pages")
    return runner.create_batch(
        session,
        store,
        project_id=project_id,
        kind=BOM_KIND,
        filename=filename or "bom.pdf",
        data=data,
        user=user,
        mime=PDF_MIME,
        extra={"pages": pages},
    )


class _Ops:
    """Trusted `create` ops stamped by the requesting user from the server's install."""

    def __init__(self, project_id: uuid.UUID, user_id: uuid.UUID, reason: str):
        self.project_id = project_id
        self.user_id = user_id
        self.reason = reason
        self.ts = datetime.now(UTC)
        self.ops: list[OpIn] = []

    def create(self, entity_kind: str, payload: dict[str, Any]) -> uuid.UUID:
        self.ts += timedelta(microseconds=1)
        eid = payload.get("id") or uuid7()
        self.ops.append(
            OpIn(
                op_id=uuid7(),
                project_id=self.project_id,
                user_id=self.user_id,
                install_id=SERVER_INSTALL_ID,
                client_ts=self.ts,
                change_type=CHANGE_TYPE,
                reason=self.reason,
                entity_kind=entity_kind,
                entity_id=eid,
                kind="create",
                payload=jsonable({"id": eid, **payload}),
            )
        )
        return eid

    def set(
        self, entity_kind: str, entity_id: uuid.UUID, fld: str, was: Any, now: Any, base: Any
    ) -> None:
        self.ts += timedelta(microseconds=1)
        self.ops.append(
            OpIn(
                op_id=uuid7(),
                project_id=self.project_id,
                user_id=self.user_id,
                install_id=SERVER_INSTALL_ID,
                client_ts=self.ts,
                change_type=CHANGE_TYPE,
                reason=self.reason,
                entity_kind=entity_kind,
                entity_id=entity_id,
                kind="set",
                field=fld,
                was=jsonable(was),
                now=jsonable(now),
                base_op_id=base,
            )
        )

    def delete(self, entity_kind: str, entity_id: uuid.UUID, base: Any, reason: str) -> None:
        self.ts += timedelta(microseconds=1)
        self.ops.append(
            OpIn(
                op_id=uuid7(),
                project_id=self.project_id,
                user_id=self.user_id,
                install_id=SERVER_INSTALL_ID,
                client_ts=self.ts,
                change_type=CHANGE_TYPE,
                reason=reason,
                entity_kind=entity_kind,
                entity_id=entity_id,
                kind="delete",
                base_op_id=base,
            )
        )


def touched_by_person(session: Session, ids: list[uuid.UUID]) -> set[uuid.UUID]:
    """The drafts among `ids` a person has changed: any op on them from an iPad, not an import
    job (T222). A pool line a person put there or edited is never drawn down by the riser."""
    if not ids:
        return set()
    return set(
        session.scalars(
            select(Op.entity_id)
            .where(Op.entity_id.in_(ids), Op.install_id != SERVER_INSTALL_ID)
            .distinct()
        )
    )


def _head(session: Session, entity_id: uuid.UUID, fld: str) -> uuid.UUID | None:
    return session.scalar(
        select(FieldHead.op_id).where(FieldHead.entity_id == entity_id, FieldHead.field == fld)
    )


def riser_drafts(session: Session, project_id: uuid.UUID) -> list[DraftDevice]:
    """The riser's device drafts no BOM line has met yet (`source_ref.bom` unset): what a
    Material List imported after the riser draws down (T222)."""
    rows = session.scalars(
        select(DraftDevice)
        .where(
            DraftDevice.project_id == project_id,
            DraftDevice.deleted_at.is_(None),
            DraftDevice.state != "rejected",
        )
        .order_by(DraftDevice.id)
    )
    return [
        d
        for d in rows
        if (d.source_ref or {}).get("kind") == "riser_symbol" and "bom" not in d.source_ref
    ]


class Drawn:
    """What a Material List imported after the riser does to the drafts (T222): the riser's
    drafts it meets get `source_ref.bom` (set ops), its lines the riser placed go (delete ops,
    after their create, so the drafts' `source_ref.bom.draft_id` names a line that exists)."""

    def __init__(self) -> None:
        self.sets: list[tuple[uuid.UUID, str, Any, Any, uuid.UUID | None]] = []
        self.deleted: list[tuple[uuid.UUID, str]] = []
        self.outcome: reconcile.Outcome | None = None

    def apply(self, ops: _Ops) -> None:
        for eid, fld, was, now, base in self.sets:
            ops.set("draft_device", eid, fld, was, now, base)
        created = {o.entity_id: o.op_id for o in ops.ops if o.kind == "create"}
        for eid, reason in self.deleted:
            ops.delete("draft_device", eid, created.get(eid), reason)

    def stats(self) -> dict[str, Any]:
        if self.outcome is None:
            return {}
        return {
            **self.outcome.stats(),
            "pool_deleted": len(self.deleted),
            "riser_drafts_met": sum(1 for s in self.sets if s[1] == "source_ref"),
            "findings": self.outcome.findings,
        }


def draw_down(session: Session, project_id: uuid.UUID, rows: list[dict[str, Any]]) -> Drawn:
    """A Material List after the riser (T222, D325): the same `reconcile.reconcile` the riser
    job runs when the BOM came first, over this file's pool lines and the riser's drafts no BOM
    line has met. Changes `rows` (the lines about to be created) in place."""
    drawn = Drawn()
    pool = [
        r
        for r in rows
        if r.get("level_id") is None
        and r.get("level_basis") == "project_pool"
        and not r["source_ref"].get("venue")
    ]
    riser = riser_drafts(session, project_id)
    if not pool or not riser:
        return drawn
    lines = [
        reconcile.Line(
            id=r["id"],
            model=r["model"] or "",
            model_raw=r.get("model_raw") or r["model"] or "",
            candidates=list(r.get("candidates") or [r["model"]]),
            qty=r.get("qty") or 0,
            accessories=list(r.get("accessories") or []),
            source_ref=dict(r["source_ref"]),
            conflicts=list(r.get("conflicts") or []),
        )
        for r in pool
    ]
    placed = [
        reconcile.Placed(
            id=d.id,
            level_code=(d.source_ref or {}).get("level_code"),
            model=d.model or "",
            candidates=list(d.candidates or [d.model or ""]),
            qty=d.qty or 0,
            accessories=list(d.accessories or []),
            source_ref=dict(d.source_ref or {}),
            conflicts=list(d.conflicts or []),
        )
        for d in riser
    ]
    drawn.outcome = reconcile.reconcile(lines, placed)
    for r, ln in zip(pool, lines, strict=True):
        r["qty"] = ln.qty
        r["conflicts"] = ln.conflicts or None
        r["source_ref"] = ln.source_ref
        if len(ln.candidates) > 1:  # the riser names the other range (D326)
            r["candidates"] = ln.candidates
        if ln.deleted:
            drawn.deleted.append((r["id"], ln.deleted))
    for d, p in zip(riser, placed, strict=True):
        if p.source_ref != (d.source_ref or {}):
            drawn.sets.append(
                (d.id, "source_ref", d.source_ref, p.source_ref, _head(session, d.id, "source_ref"))
            )
        if len(p.candidates) > 1 and p.candidates != (d.candidates or []):
            drawn.sets.append(
                (d.id, "candidates", d.candidates, p.candidates, _head(session, d.id, "candidates"))
            )
        now = p.conflicts or None
        if now != (sorted(set(d.conflicts)) if d.conflicts else None):
            drawn.sets.append(
                (d.id, "conflicts", d.conflicts, now, _head(session, d.id, "conflicts"))
            )
    return drawn


class _Body:
    since: int | None = None

    def __init__(self, project_id: uuid.UUID):
        self.project_id = project_id


# ---------------------------------------------------------------- the target


def target_of(session: Session, project_id: uuid.UUID) -> bom_extract.Target:
    """The project's levels and `model_map` / `level_alias` vocabulary, and the device-type
    library (the app library: one library for every project, T196, D287 (1)) as the extractor
    reads them."""
    levels = {
        lv.level: lv.id
        for lv in session.scalars(
            select(Level).where(Level.project_id == project_id, Level.deleted_at.is_(None))
        )
    }
    model_map = _vocab_map(session, project_id, "model_map")
    level_alias = _vocab_map(session, project_id, "level_alias")
    library: list[bom_extract.LibraryModel] = []
    rows = session.scalars(
        select(LibraryType)
        .where(
            LibraryType.deleted_at.is_(None),
            LibraryType.state != "rejected",
            LibraryType.project_id.is_(None),
        )
        .order_by(LibraryType.id)
    )
    for t in rows:
        library.append(
            bom_extract.LibraryModel(
                model=t.model,
                category=t.category,
                aliases=tuple(str(a) for a in (t.aliases or []) if a),
                role=t.role,
                accessory_only=bool(t.accessory_only),
                accessories=tuple(
                    str(a["model"])
                    for a in (t.optional_accessories or [])
                    if isinstance(a, dict) and a.get("model")
                ),
            )
        )
    return bom_extract.Target(
        levels=levels, model_map=model_map, level_alias=level_alias, library=library
    )


def _vocab_map(session: Session, project_id: uuid.UUID, list_name: str) -> dict[str, str]:
    """`vocab(<list>)` rows as raw → canonical: a variant row's `value` maps to the `value` of
    the row its `canonical_of_id` points at (D187)."""
    rows = {
        v.id: v
        for v in session.scalars(
            select(Vocab).where(
                Vocab.project_id == project_id,
                Vocab.list == list_name,
                Vocab.deleted_at.is_(None),
                Vocab.state != "rejected",
            )
        )
    }
    out: dict[str, str] = {}
    for v in rows.values():
        if v.canonical_of_id is not None and (canon := rows.get(v.canonical_of_id)) is not None:
            out[v.value] = canon.value
    return out


# --------------------------------------------------------------- the job


def import_bom(session: Session, store: ObjectStore, batch: ImportBatch) -> dict[str, Any]:
    """Apply one queued BOM batch inside the caller's transaction; returns its stats."""
    if batch.kind != BOM_KIND:
        raise runner.ImportError_(f"not a BOM batch: {batch.kind}")
    files = batch.files or []
    if not files:
        raise runner.ImportError_("batch has no file")
    entry = files[0]
    project = session.scalars(
        select(Project).where(Project.id == batch.project_id).with_for_update()
    ).first()
    if project is None:
        raise runner.ImportError_(f"unknown project {batch.project_id}")

    earlier = session.scalars(
        select(ImportBatch).where(
            ImportBatch.project_id == project.id,
            ImportBatch.id != batch.id,
            ImportBatch.kind == BOM_KIND,
            ImportBatch.job_state == "done",
        )
    ).all()
    for b in earlier:
        if any(f.get("sha256") == entry.get("sha256") for f in (b.files or [])):
            return {"skipped": "already extracted", "earlier_batch": str(b.id)}

    try:
        data = store.read(entry["key"])
    except KeyError as e:
        raise runner.ImportError_(f"file {entry.get('key')} is not in the object store") from e

    target = target_of(session, project.id)
    try:
        result, lines = bom_extract.extract(data, target, ocr.ocr_page if ocr.available() else None)
    except bom_extract.NeedsOcr as e:
        raise runner.ImportError_(f"{e} (install tesseract-ocr on the server)") from e
    except ocr.OcrError as e:
        raise runner.ImportError_(str(e)) from e
    if not lines:
        raise runner.ImportError_(
            "no BOM table found (neither a submittal BOM nor a Material List)"
        )

    requester = session.get(User, batch.created_by_id) if batch.created_by_id else None
    user_id = (requester or system_user(session, "import")).id
    name = str(entry.get("name") or "bom.pdf")
    ops = _Ops(project.id, user_id, f"{REASON}: {name}")
    rows = [
        {
            "id": uuid7(),
            "project_id": project.id,
            "import_batch_id": batch.id,
            **draft.row(),
            "source_ref": {**draft.row()["source_ref"], "file": name},
        }
        for draft in result.drafts
    ]
    drawn = draw_down(session, project.id, rows)
    for row in rows:
        ops.create("draft_device", row)
    drawn.apply(ops)
    push = Push(session, _Body(project.id), trusted=True)
    out = push.run(ops.ops)
    not_applied = [r for r in out.results if r.outcome != "applied"]
    if not_applied:
        raise runner.ImportError_(
            f"{len(not_applied)} ops did not apply: "
            + ", ".join(f"{r.op_id} {r.outcome}" for r in not_applied[:5])
        )
    pages = sorted({ln.page for ln in lines})
    ocr_pages = sorted({ln.page for ln in lines if ln.extraction == "ocr"})
    stats = {
        "file": name,
        "lines": len(lines),
        "pages": pages,
        "ocr_pages": ocr_pages,
        "jobs": sorted({ln.job for ln in lines if ln.job}),
        **result.stats(),
        **drawn.stats(),
        "excluded_lines": [e.out() for e in result.excluded],
        "ops": len(ops.ops),
        "last_server_seq": push.seq,
    }
    _event(
        "bom_applied",
        batch=str(batch.id),
        project=str(project.id),
        **{k: v for k, v in stats.items() if k != "excluded_lines"},
    )
    return stats


def run_queued(
    session_factory: runner.SessionFactory, store: ObjectStore, limit: int = 1
) -> list[str]:
    """Worker tick: run up to `limit` queued BOM batches, oldest first."""
    return runner.run_queued(session_factory, store, limit, kinds=(BOM_KIND,), job=import_bom)


# ------------------------------------------------------------------- CLI


def main(argv: list[str] | None = None) -> int:
    from app.db import SessionLocal
    from app.storage import get_object_store

    parser = argparse.ArgumentParser(prog="python -m app.jobs.bom")
    parser.add_argument("project_id", type=uuid.UUID)
    parser.add_argument("pdf", help="path to the BOM PDF")
    parser.add_argument("--user", default=None, help="team name to record as the uploader")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    data = Path(args.pdf).read_bytes()
    store = get_object_store()
    with SessionLocal() as s:
        user = upsert_user(s, args.user) if args.user else None
        try:
            batch = create_bom_batch(
                s,
                store,
                project_id=args.project_id,
                filename=Path(args.pdf).name,
                data=data,
                user=user,
            )
        except runner.ImportError_ as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
    state = runner.run_batch(SessionLocal, store, batch.id, job=import_bom)
    with SessionLocal() as s:
        print(json.dumps(runner.batch_out(s.get(ImportBatch, batch.id)), indent=2, default=str))
    return 0 if state in ("done", "skipped") else 1


if __name__ == "__main__":
    raise SystemExit(main())
