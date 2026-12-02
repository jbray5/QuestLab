"""Side quests: a look behind every step, like a campfire's glow (Plan 144).

Adds ``side_quests.ambience``: nullable, so every existing quest keeps its plain look. Additive.

Revision ID: 0069
Revises: 0068
"""

import sqlalchemy as sa

from alembic import op

revision = "0069"
down_revision = "0068"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the column, empty for every existing quest."""
    op.add_column("side_quests", sa.Column("ambience", sa.String(length=20), nullable=True))


def downgrade() -> None:
    """Drop it. Never downgrade prod."""
    op.drop_column("side_quests", "ambience")
