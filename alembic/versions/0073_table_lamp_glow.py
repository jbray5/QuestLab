"""Table state: lamps the DM has lit (Plan 160).

Adds one nullable column to ``table_states``. Additive.

- ``lamp_glow``: a JSON object, battle map id to the light the DM has put in that map's unlit
  lamps (a colour, an optional second colour, how bright). Empty until the DM lights one. The
  players' projection carries only the entry of the map that is showing.

Revision ID: 0073
Revises: 0072
"""

import sqlalchemy as sa

from alembic import op

revision = "0073"
down_revision = "0072"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the column, empty for every existing table."""
    op.add_column("table_states", sa.Column("lamp_glow", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Drop it. Never downgrade prod."""
    op.drop_column("table_states", "lamp_glow")
