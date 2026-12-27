"""Table run tools: a switch for turn calls, map looks and a set-aside tray (Plan 162).

Three columns, all additive.

- ``sessions.player_calls``: whether players' phones may send turn calls in this session's
  fights. True for every existing session, which is how they behave today.
- ``table_states.map_dress``: a JSON object, battle map id to what the DM has switched on
  for that map (how it is drawn, a lamp's filled mark, the DM's own notes by round). The
  players' projection carries only the look and the mark of the map that is showing.
- ``table_states.aside_label``: the name over the tray of tokens set aside from the board.

Revision ID: 0075
Revises: 0074
"""

import sqlalchemy as sa

from alembic import op

revision = "0075"
down_revision = "0074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the columns; existing sessions keep turn calls on."""
    op.add_column(
        "sessions",
        sa.Column("player_calls", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.add_column("table_states", sa.Column("map_dress", sa.JSON(), nullable=True))
    op.add_column("table_states", sa.Column("aside_label", sa.String(length=24), nullable=True))


def downgrade() -> None:
    """Drop them. Never downgrade prod."""
    op.drop_column("table_states", "aside_label")
    op.drop_column("table_states", "map_dress")
    op.drop_column("sessions", "player_calls")
