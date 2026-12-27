"""Monster stat blocks: the DM's run note (Plan 153).

Adds one nullable column to ``monster_stat_blocks``. Additive.

- ``run_note``: how the DM means to run the creature at the table, in their own words. DM-only:
  returned only to someone who may edit the row, and never part of anything a player is sent.

Revision ID: 0072
Revises: 0071
"""

import sqlalchemy as sa

from alembic import op

revision = "0072"
down_revision = "0071"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the column, empty for every existing monster."""
    op.add_column(
        "monster_stat_blocks", sa.Column("run_note", sa.String(length=600), nullable=True)
    )


def downgrade() -> None:
    """Drop it. Never downgrade prod."""
    op.drop_column("monster_stat_blocks", "run_note")
