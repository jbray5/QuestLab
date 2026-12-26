"""Turn calls: what a player says their character does, for the DM to rule on (Plan 161).

Creates ``turn_calls``. Additive only: no existing table changes.

No foreign keys on purpose: a call is a short-lived record of one moment in a fight, and it
must never be the reason a session or a character cannot be deleted. The service deletes a
session's calls with the session.

Revision ID: 0074
Revises: 0073
"""

import sqlalchemy as sa

from alembic import op

revision = "0074"
down_revision = "0073"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create turn_calls with its indexes."""
    op.create_table(
        "turn_calls",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("character_id", sa.Uuid(), nullable=False),
        sa.Column("cost", sa.String(length=10), nullable=False, server_default="action"),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False, server_default=""),
        sa.Column("detail", sa.String(length=160), nullable=True),
        sa.Column("targets", sa.JSON(), nullable=True),
        sa.Column("attack_total", sa.Integer(), nullable=True),
        sa.Column("attack_die", sa.Integer(), nullable=True),
        sa.Column("amount", sa.Integer(), nullable=True),
        sa.Column("effect", sa.String(length=10), nullable=False, server_default="none"),
        sa.Column("damage_type", sa.String(length=30), nullable=True),
        sa.Column("note", sa.String(length=240), nullable=True),
        sa.Column("character_spell_id", sa.Uuid(), nullable=True),
        sa.Column("slot_level", sa.Integer(), nullable=True),
        sa.Column("ritual", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("feature_id", sa.Uuid(), nullable=True),
        sa.Column("feature_amount", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("off_turn", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("status", sa.String(length=10), nullable=False, server_default="waiting"),
        sa.Column("dm_note", sa.String(length=240), nullable=True),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("result_effect", sa.String(length=10), nullable=True),
        sa.Column("changed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_turn_calls_session_id", "turn_calls", ["session_id"])
    op.create_index("ix_turn_calls_character_id", "turn_calls", ["character_id"])
    op.create_index("ix_turn_calls_status", "turn_calls", ["status"])


def downgrade() -> None:
    """Drop the table. Lossy only for the calls themselves. Never downgrade prod."""
    op.drop_index("ix_turn_calls_status", table_name="turn_calls")
    op.drop_index("ix_turn_calls_character_id", table_name="turn_calls")
    op.drop_index("ix_turn_calls_session_id", table_name="turn_calls")
    op.drop_table("turn_calls")
