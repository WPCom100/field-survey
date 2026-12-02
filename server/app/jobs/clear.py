"""Clear one import batch so the same file can be imported again (T227, Landry 2026-12-01: "clear
the bom from the project and devices drafts. Keep everything else so i can just reupload the bom").

    python -m app.jobs.clear <batch_id>          # dry run: what would go
    python -m app.jobs.clear <batch_id> --yes    # delete ops for its drafts, the batch `failed`

The batch's device and cable drafts get a `delete` op each (soft delete, CLAUDE.md §5: every iPad
drops them on its next sync); the batch row stays, `job_state` `failed` with the reason in
`stats.error` and the counts in `stats.cleared` — only a `done` batch makes a file "already
extracted", so the same file runs again. The project, its levels, vocabulary and every other
batch stay. Refused when a draft of the batch was accepted (it may have made devices) or another
batch's draft names one of its drafts as its BOM line (`source_ref.bom`: that draw-down would be
left pointing at a gone line).
"""

from __future__ import annotations

import json
import sys
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import system_user
from app.jobs import runner
from app.jobs.bom import _Body, _head, _Ops
from app.models import DraftCable, DraftDevice, ImportBatch
from app.sync import Push

REASON = "Cleared for re-import"


def plan(session: Session, batch_id: uuid.UUID) -> tuple[ImportBatch, list, list]:
    batch = session.get(ImportBatch, batch_id)
    if batch is None:
        raise runner.ImportError_(f"no import batch {batch_id}")
    devices = session.scalars(
        select(DraftDevice).where(
            DraftDevice.import_batch_id == batch_id, DraftDevice.deleted_at.is_(None)
        )
    ).all()
    cables = session.scalars(
        select(DraftCable).where(
            DraftCable.import_batch_id == batch_id, DraftCable.deleted_at.is_(None)
        )
    ).all()
    taken = [d for d in [*devices, *cables] if d.state in ("accepted", "edited")]
    if taken:
        raise runner.ImportError_(f"{len(taken)} drafts of this batch are accepted: not cleared")
    ids = {str(d.id) for d in devices}
    others = session.scalars(
        select(DraftDevice).where(
            DraftDevice.project_id == batch.project_id,
            DraftDevice.deleted_at.is_(None),
            DraftDevice.import_batch_id != batch_id,
        )
    ).all()
    named = [o for o in others if ((o.source_ref or {}).get("bom") or {}).get("draft_id") in ids]
    if named:
        raise runner.ImportError_(
            f"{len(named)} drafts of another batch drew this batch's lines down: not cleared"
        )
    return batch, list(devices), list(cables)


def clear(session: Session, batch_id: uuid.UUID, *, apply: bool, why: str = REASON) -> dict:
    """Count (and with `apply`, delete) one batch's drafts in the caller's transaction."""
    batch, devices, cables = plan(session, batch_id)
    out: dict[str, Any] = {
        "batch": str(batch.id),
        "kind": batch.kind,
        "file": (batch.files or [{}])[0].get("name"),
        "job_state": batch.job_state,
        "draft_devices": len(devices),
        "draft_cables": len(cables),
    }
    if not apply:
        return out
    # as the uploader: their own later edits on a draft (an Accept undone) are no conflict with
    # its delete (D37); a draft someone else changed still goes to review, and nothing is cleared
    user_id = batch.created_by_id or system_user(session, "import").id
    ops = _Ops(batch.project_id, user_id, why)
    for kind, rows in (("draft_device", devices), ("draft_cable", cables)):
        for d in rows:
            ops.delete(kind, d.id, _head(session, d.id, "deleted_at"), why)
    push = Push(session, _Body(batch.project_id), trusted=True)
    res = push.run(ops.ops)
    bad = [r for r in res.results if r.outcome != "applied"]
    if bad:
        raise runner.ImportError_(f"{len(bad)} delete ops did not apply")
    batch.job_state = "failed"
    batch.stats = {**(batch.stats or {}), "error": why, "cleared": out}
    session.flush()
    return out


def main(argv: list[str]) -> int:
    from app.db import SessionLocal

    if not argv or argv[1:] not in ([], ["--yes"]):
        print("usage: python -m app.jobs.clear <batch_id> [--yes]", file=sys.stderr)
        return 2
    apply = argv[1:] == ["--yes"]
    with SessionLocal() as s:
        try:
            out = clear(s, uuid.UUID(argv[0]), apply=apply)
        except runner.ImportError_ as e:
            print(f"clear: {e}", file=sys.stderr)
            return 1
        if apply:
            s.commit()
    print(json.dumps(out, indent=1))
    print("clear: done" if apply else "clear: dry run — nothing changed (add --yes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
