"""import kind floor_review (T238, D337)

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-02

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0025"
down_revision: Union[str, Sequence[str], None] = "0024"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_KINDS = "'bom', 'riser', 'plans', 'master_xlsx', 'floor_xlsx', 'mss', 'davinci'"
NEW_KINDS = OLD_KINDS + ", 'floor_review'"


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_constraint(op.f("ck_import_batch_kind"), "import_batch", type_="check")
    op.create_check_constraint(
        op.f("ck_import_batch_kind"), "import_batch", f"kind IN ({NEW_KINDS})"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("DELETE FROM import_batch WHERE kind = 'floor_review'")
    op.drop_constraint(op.f("ck_import_batch_kind"), "import_batch", type_="check")
    op.create_check_constraint(
        op.f("ck_import_batch_kind"), "import_batch", f"kind IN ({OLD_KINDS})"
    )
