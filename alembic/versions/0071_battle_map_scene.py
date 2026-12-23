"""Battle maps: scene data for the immersive table (Plan 149).

Adds one nullable JSON column to ``battle_maps``. A map with none keeps rendering as its flat
picture. Additive.

- ``scene``: what the immersive table builds on the picture (raised floors, ladders, a trunk, a
  canopy, lamps). Its shape is ``domain.map_scene.MapScene``. It rides the table projection, so
  every screen at the table reads it.

Revision ID: 0071
Revises: 0070
"""

import sqlalchemy as sa

from alembic import op

revision = "0071"
down_revision = "0070"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the column, empty for every existing map."""
    op.add_column("battle_maps", sa.Column("scene", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Drop it. Never downgrade prod."""
    op.drop_column("battle_maps", "scene")
