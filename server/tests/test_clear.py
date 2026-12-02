"""T227: clear one import batch so the same file runs again — its drafts get delete ops (soft,
every iPad drops them), the batch is `failed` with the reason, the project and the rest stay."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from test_bom import _project

from app.auth import upsert_user
from app.ids import uuid7
from app.jobs import clear, runner
from app.models import DraftDevice, ImportBatch, Level, Op
from app.sync import SERVER_INSTALL_ID, OpIn, Push, jsonable


class _Body:
    since = None

    def __init__(self, pid: uuid.UUID):
        self.project_id = pid


def _batch(session, project_id, n: int, kind: str = "bom") -> ImportBatch:
    me = upsert_user(session, "Landry")
    batch = ImportBatch(
        id=uuid7(),
        project_id=project_id,
        kind=kind,
        files=[{"name": "IAH.pdf", "sha256": "e" * 64}],
        job_state="done",
        stats={"drafts": n},
        created_by_id=me.id,
    )
    session.add(batch)
    session.flush()
    ops = []
    for i in range(n):
        eid = uuid7()
        row = {
            "id": eid,
            "project_id": project_id,
            "import_batch_id": batch.id,
            "model": f"PI100{i}",
            "qty": 1,
            "state": "proposed",
            "source_ref": {"kind": "bom_line", "line": 10 * (i + 1)},
        }
        ops.append(
            OpIn(
                op_id=uuid7(),
                project_id=project_id,
                user_id=me.id,
                install_id=SERVER_INSTALL_ID,
                client_ts=datetime.now(UTC),
                change_type="Master edit",
                entity_kind="draft_device",
                entity_id=eid,
                kind="create",
                payload=jsonable(row),
            )
        )
    Push(session, _Body(project_id), trusted=True).run(ops)
    session.commit()
    return batch


def test_clear_a_batch_and_import_the_file_again(session):
    project_id, levels = _project(session, ("01", "02"))
    batch = _batch(session, project_id, 3)
    other = _batch(session, project_id, 1, kind="riser")
    # the uploader accepted one on an iPad and undid it: their own edits are no conflict (D37)
    me = upsert_user(session, "Landry")
    first = session.scalars(
        select(DraftDevice).where(DraftDevice.import_batch_id == batch.id)
    ).first()
    head = session.scalars(select(Op).where(Op.entity_id == first.id)).first()
    ipad, ts = uuid7(), datetime.now(UTC)
    sets = [
        OpIn(
            op_id=uuid7(),
            project_id=project_id,
            user_id=me.id,
            install_id=ipad,
            client_ts=ts,
            change_type="Master edit",
            entity_kind="draft_device",
            entity_id=first.id,
            kind="set",
            field="state",
            was="proposed",
            now="edited",
            base_op_id=head.op_id,
        )
    ]
    sets.append(
        sets[0].model_copy(
            update={
                "op_id": uuid7(),
                "was": "edited",
                "now": "proposed",
                "base_op_id": sets[0].op_id,
            }
        )
    )
    Push(session, _Body(project_id)).run(sets)
    session.commit()
    out = clear.clear(session, batch.id, apply=False)
    assert (out["draft_devices"], out["draft_cables"], out["job_state"]) == (3, 0, "done")
    session.rollback()
    assert all(d.deleted_at is None for d in session.scalars(select(DraftDevice)))

    clear.clear(session, batch.id, apply=True)
    session.commit()
    session.expire_all()
    mine = session.scalars(select(DraftDevice).where(DraftDevice.import_batch_id == batch.id))
    assert all(d.deleted_at is not None for d in mine)
    theirs = session.scalars(select(DraftDevice).where(DraftDevice.import_batch_id == other.id))
    assert all(d.deleted_at is None for d in theirs)
    b = session.get(ImportBatch, batch.id)
    assert b.job_state == "failed" and b.stats["error"] == clear.REASON
    assert b.stats["cleared"]["draft_devices"] == 3
    deletes = session.scalars(select(Op).where(Op.kind == "delete")).all()
    assert (
        len(deletes) == 3
        and all(o.user_id == me.id for o in deletes)
        and {o.entity_kind for o in deletes} == {"draft_device"}
    )
    # the levels stay; only a `done` batch makes the file "already extracted"
    assert len(session.scalars(select(Level).where(Level.project_id == project_id)).all()) == 2
    assert session.get(ImportBatch, other.id).job_state == "done"


def test_clear_refuses_an_accepted_draft_and_a_drawn_line(session):
    project_id, _ = _project(session, ("01",))
    batch = _batch(session, project_id, 2)
    d = session.scalars(select(DraftDevice).where(DraftDevice.import_batch_id == batch.id)).first()
    d.state = "accepted"
    session.commit()
    with pytest.raises(runner.ImportError_, match="accepted"):
        clear.clear(session, batch.id, apply=True)
    session.rollback()
    d = session.get(DraftDevice, d.id)
    d.state = "proposed"
    riser = _batch(session, project_id, 1, kind="riser")
    r = session.scalars(select(DraftDevice).where(DraftDevice.import_batch_id == riser.id)).first()
    r.source_ref = {"kind": "riser_symbol", "bom": {"draft_id": str(d.id)}}
    session.commit()
    with pytest.raises(runner.ImportError_, match="drew this batch"):
        clear.clear(session, batch.id, apply=True)
    with pytest.raises(runner.ImportError_, match="no import batch"):
        clear.clear(session, uuid7(), apply=False)
