"""Battle maps: a DM-only picture, a grid drawn into the art, and floors (Plan 148).

Adds six columns to ``battle_maps``. Every existing map keeps working as it did: no DM picture,
its own grid lines, no floors. Additive.

- ``dm_image_url``: a second picture only the DM's screens draw.
- ``grid_drawn``: the art already shows the grid, so no lines are drawn over it.
- ``board_id``, ``floor_order``, ``floor_name``, ``floor_hidden``: a map can be one floor of a
  board. ``board_id`` is the first floor's id. It is indexed and has no foreign key, like
  ``table_states.active_map_id``; the service keeps it honest.

Revision ID: 0070
Revises: 0069
"""

import sqlalchemy as sa

from alembic import op

revision = "0070"
down_revision = "0069"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the columns, empty or false for every existing map."""
    op.add_column("battle_maps", sa.Column("dm_image_url", sa.String(length=1000), nullable=True))
    op.add_column(
        "battle_maps",
        sa.Column("grid_drawn", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("battle_maps", sa.Column("board_id", sa.Uuid(), nullable=True))
    op.add_column(
        "battle_maps",
        sa.Column("floor_order", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("battle_maps", sa.Column("floor_name", sa.String(length=80), nullable=True))
    op.add_column(
        "battle_maps",
        sa.Column("floor_hidden", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_battle_maps_board_id", "battle_maps", ["board_id"])


def downgrade() -> None:
    """Drop them. Never downgrade prod."""
    op.drop_index("ix_battle_maps_board_id", table_name="battle_maps")
    op.drop_column("battle_maps", "floor_hidden")
    op.drop_column("battle_maps", "floor_name")
    op.drop_column("battle_maps", "floor_order")
    op.drop_column("battle_maps", "board_id")
    op.drop_column("battle_maps", "grid_drawn")
    op.drop_column("battle_maps", "dm_image_url")
