"""Database engine and session factory.

Reads ``DB_BACKEND`` from the environment to select Postgres (production) or
DuckDB (local dev / tests).  The engine is a module-level singleton — import
``get_session`` to obtain a managed database session.

Usage::

    from db.base import get_session

    with get_session() as session:
        results = session.exec(select(Campaign)).all()
"""

import json
import os
import uuid
from collections.abc import Generator
from datetime import date, datetime

from sqlalchemy import text
from sqlmodel import Session, SQLModel, create_engine


def _json_serializer(obj: object) -> str:
    """JSON serializer that handles UUID, datetime, and date objects.

    Used as the ``json_serializer`` for the SQLAlchemy engine so that JSON
    columns containing UUIDs (e.g. ``attending_pc_ids``) are stored correctly
    in DuckDB (and Postgres).
    """

    def _default(o: object) -> object:
        if isinstance(o, uuid.UUID):
            return str(o)
        if isinstance(o, datetime):
            return o.isoformat()
        if isinstance(o, date):
            return o.isoformat()
        raise TypeError(f"Object of type {type(o).__name__} is not JSON serializable")

    return json.dumps(obj, default=_default)


import domain  # noqa: E305, E402, F401 — registers all SQLModel table classes with metadata

_engine = None


def _build_connection_string() -> str:
    """Construct the DB connection string from environment variables.

    Returns:
        SQLAlchemy-compatible connection string.

    Raises:
        ValueError: If DB_BACKEND is unrecognised.
    """
    backend = os.environ.get("DB_BACKEND", "postgres").lower()

    if backend == "postgres":
        host = os.environ.get("PGHOST", "localhost")
        port = os.environ.get("PGPORT", "5432")
        dbname = os.environ.get("PGDATABASE", "questlab")
        user = os.environ.get("PGUSER", "questlab")
        password = os.environ.get("PGPASSWORD", "")
        sslmode = os.environ.get("PGSSLMODE", "require")
        return (
            f"postgresql+psycopg2://{user}:{password}@{host}:{port}/{dbname}" f"?sslmode={sslmode}"
        )

    if backend == "duckdb":
        path = os.environ.get("DUCKDB_PATH", "./data/app.duckdb")
        return f"duckdb:///{path}"

    raise ValueError(f"Unknown DB_BACKEND: {backend!r}. Must be 'postgres' or 'duckdb'.")


def get_engine():
    """Return the module-level database engine singleton.

    Creates the engine on first call using environment configuration.

    Returns:
        SQLAlchemy Engine instance.
    """
    global _engine
    if _engine is None:
        connection_string = _build_connection_string()
        _engine = create_engine(connection_string, echo=False, json_serializer=_json_serializer)
    return _engine


def create_db_and_tables() -> None:
    """Create all SQLModel tables in the database.

    Used for test setup with in-memory or DuckDB databases.  In production,
    Alembic migrations are the authoritative schema source.
    """
    SQLModel.metadata.create_all(get_engine())


def patch_duckdb_schema() -> None:
    """Apply additive schema changes to an existing DuckDB database.

    Runs ``ALTER TABLE … ADD COLUMN IF NOT EXISTS`` for every column that was
    added after the initial ``create_all``.  Safe to call on every startup —
    DuckDB accepts ``IF NOT EXISTS`` so it is a no-op when the column already
    exists.  Only executes when ``DB_BACKEND=duckdb``.
    """
    if os.environ.get("DB_BACKEND", "postgres").lower() != "duckdb":
        return
    engine = get_engine()
    patches = [
        # 0002 — map scale
        "ALTER TABLE maps ADD COLUMN IF NOT EXISTS scale VARCHAR(20) DEFAULT 'DUNGEON'",
        "UPDATE maps SET scale = 'DUNGEON' WHERE scale = 'Dungeon'",
        # 0003 — dungeon builder fields
        "ALTER TABLE map_nodes ADD COLUMN IF NOT EXISTS width INTEGER DEFAULT 200",
        "ALTER TABLE map_nodes ADD COLUMN IF NOT EXISTS height INTEGER DEFAULT 120",
        "ALTER TABLE map_nodes ADD COLUMN IF NOT EXISTS loot_notes VARCHAR",
        "ALTER TABLE map_nodes ADD COLUMN IF NOT EXISTS trap_notes VARCHAR",
        "ALTER TABLE map_edges ADD COLUMN IF NOT EXISTS door_type VARCHAR(20) DEFAULT 'OPEN'",
        # Fix rows stored with lowercase value instead of SQLAlchemy enum name
        "UPDATE map_edges SET door_type = 'OPEN' WHERE door_type = 'open'",
        # 0004 — image urls
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS image_url VARCHAR(500)",
        "ALTER TABLE monster_stat_blocks ADD COLUMN IF NOT EXISTS image_url VARCHAR(500)",
        # portrait_url was in initial schema for player_characters but guard anyway
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS portrait_url VARCHAR(500)",
        # 0005 — campaign description
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS description TEXT",
        # 0006 — session combat state columns on sessions
        # (session_combatants table itself is created by create_all on first boot
        # since it's a new table, not a column on an existing one.)
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS combat_round INTEGER DEFAULT 1",
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS combat_active_combatant_id VARCHAR",
        # 0009 — weapon columns on items (Plan 00018)
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS weapon_category VARCHAR(40)",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS damage_die VARCHAR(20)",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS damage_type VARCHAR(20)",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS weapon_properties JSON",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS versatile_damage VARCHAR(20)",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS weapon_range VARCHAR(40)",
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS mastery VARCHAR(20)",
        # 0011 — persistent slot-consumption tracker (Plan 00020)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS spell_slots_used JSON",
        # 0013 — combat state (Plan 00023)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS temp_hp INTEGER DEFAULT 0",
        (
            "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS "
            "heroic_inspiration BOOLEAN DEFAULT FALSE"
        ),
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS concentration_on VARCHAR(120)",
        (
            "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS "
            "death_save_successes INTEGER DEFAULT 0"
        ),
        (
            "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS "
            "death_save_failures INTEGER DEFAULT 0"
        ),
        # 0014 — hit dice / exhaustion / currency (Plan 00024)
        (
            "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS "
            "hit_dice_spent INTEGER DEFAULT 0"
        ),
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS exhaustion INTEGER DEFAULT 0",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS cp INTEGER DEFAULT 0",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS sp INTEGER DEFAULT 0",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS ep INTEGER DEFAULT 0",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS gp INTEGER DEFAULT 0",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS pp INTEGER DEFAULT 0",
        # 0016 — NPC player-visibility flag (Plan 38)
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS is_revealed BOOLEAN DEFAULT TRUE",
        # 0017 — NPC Table-face fields (Plan 40 Change 1)
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS quick_who VARCHAR(120)",
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS want_now VARCHAR(200)",
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS knows JSON",
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS voice VARCHAR(200)",
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS secret_short VARCHAR(200)",
        "ALTER TABLE npcs ADD COLUMN IF NOT EXISTS relationship_pings JSON",
        # 0019 — combat lifecycle + persistent combatant AC (Plan 41)
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS combat_state VARCHAR(20) DEFAULT 'idle'",
        "ALTER TABLE session_combatants ADD COLUMN IF NOT EXISTS ac INTEGER",
        # 0022 — AI board backdrop (Plan 45)
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS backdrop_url VARCHAR(1000)",
        # 0023 — minifig standees (Plan 45)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS figure_url VARCHAR(500)",
        "ALTER TABLE monster_stat_blocks ADD COLUMN IF NOT EXISTS figure_url VARCHAR(500)",
        # 0024 — AI auto-terrain heightmap (Plan 45 Tier 3)
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS heightmap_url VARCHAR(1000)",
        # 0025 — synced table weather (Plan 46)
        "ALTER TABLE table_states ADD COLUMN IF NOT EXISTS weather VARCHAR(12)",
        "ALTER TABLE table_states ADD COLUMN IF NOT EXISTS map_shelf JSON",
        # 0026 — productized diorama: ground layer + upright props (Plan 46)
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS ground_url VARCHAR(1000)",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS props JSON",
        # 0028 — Character Forge: appearance + hero render (Plan 48)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS appearance VARCHAR",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS hero_url VARCHAR(500)",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS hero_generated_at TIMESTAMPTZ",
        # 0029 — dressed-model (loadout) render (Plan 48)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS loadout_url VARCHAR(500)",
        # 0030 — hidden shops + non-gold costs (Plan 47)
        "ALTER TABLE shops ADD COLUMN IF NOT EXISTS hidden BOOLEAN DEFAULT FALSE",
        "ALTER TABLE shop_items ADD COLUMN IF NOT EXISTS cost_text VARCHAR(200)",
        # 0050 — rigged 3D figures for the immersive table (Plan 111)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS model_url VARCHAR(500)",
        "ALTER TABLE monster_stat_blocks ADD COLUMN IF NOT EXISTS model_url VARCHAR(500)",
        # 0054 / 0055 — pending level (Plan 115); the player's own notes (Plan 122)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS pending_level INTEGER",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS player_notes VARCHAR",
        # 0056 — catalog ownership (SEC-003)
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS created_by_email VARCHAR",
        "ALTER TABLE spells ADD COLUMN IF NOT EXISTS created_by_email VARCHAR",
        # 0057 — player-link tokens (SEC-002): existing PCs get a token and the
        # UUID grace period; the order matters (grace only where no token yet).
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS play_token VARCHAR",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS legacy_uuid_until TIMESTAMPTZ",
        (
            "UPDATE player_characters SET legacy_uuid_until = TIMESTAMPTZ '2026-12-01 00:00:00+00'"
            " WHERE play_token IS NULL"
        ),
        (
            "UPDATE player_characters SET play_token ="
            " 'k' || substr(md5(CAST(random() AS VARCHAR) || CAST(id AS VARCHAR)), 1, 21)"
            " WHERE play_token IS NULL"
        ),
        # 0058 — PC conditions that last between fights (UX-001)
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS conditions JSON",
        # 0059 — the friends beta (Plan 125); its two tables come from create_all
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_code VARCHAR(40)",
        # 0060 — pricing (Plan 130): Patron comps; the uploads ledger comes from create_all
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS patron_comped BOOLEAN DEFAULT FALSE",
        # 0061 — rulesets (Plan 131): every existing row reads as 2024; homebrew spells stay NULL
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS ruleset VARCHAR(4) DEFAULT '2024'",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS ruleset VARCHAR(4) DEFAULT '2024'",
        "ALTER TABLE class_features ADD COLUMN IF NOT EXISTS ruleset VARCHAR(4) DEFAULT '2024'",
        "ALTER TABLE spells ADD COLUMN IF NOT EXISTS ruleset VARCHAR(4)",
        "UPDATE spells SET ruleset = '2024' WHERE ruleset IS NULL AND created_by_email IS NULL",
        # 0062 — Tasha's custom origin switch (Plan 133); the homebrew_races and
        # homebrew_subclasses tables come from create_all
        "ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS custom_origin BOOLEAN DEFAULT FALSE",
        # 0063 — Plan 135: speeds, natural weapons, subclass counters (homebrew_feats comes
        # from create_all)
        "ALTER TABLE homebrew_races ADD COLUMN IF NOT EXISTS speeds JSON",
        "ALTER TABLE homebrew_races ADD COLUMN IF NOT EXISTS natural_weapons JSON DEFAULT '[]'",
        "ALTER TABLE homebrew_subclasses ADD COLUMN IF NOT EXISTS resources JSON DEFAULT '[]'",
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS speeds JSON",
        # 0066 — Plan 138: side quest recaps (side_quest_runs itself comes from create_all)
        "ALTER TABLE side_quest_runs ADD COLUMN IF NOT EXISTS recap TEXT",
        "ALTER TABLE side_quest_runs ADD COLUMN IF NOT EXISTS recap_at TIMESTAMPTZ",
        # 0067 — Plan 139: claims. Column only: this list runs at every start, so the
        # migration's data fix here would re-claim characters a DM had reopened.
        "ALTER TABLE player_characters ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ",
        # 0068 — Plan 142: practice runs
        "ALTER TABLE side_quest_runs ADD COLUMN IF NOT EXISTS practice BOOLEAN DEFAULT FALSE",
        # 0069 — Plan 144: a quest's look (campfire)
        "ALTER TABLE side_quests ADD COLUMN IF NOT EXISTS ambience VARCHAR(20)",
        # 0070 — Plan 148: a DM-only picture, a grid drawn into the art, and floors
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS dm_image_url VARCHAR(1000)",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS grid_drawn BOOLEAN DEFAULT FALSE",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS board_id UUID",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS floor_order INTEGER DEFAULT 0",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS floor_name VARCHAR(80)",
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS floor_hidden BOOLEAN DEFAULT FALSE",
        # 0071 — Plan 149: scene data for the immersive table
        "ALTER TABLE battle_maps ADD COLUMN IF NOT EXISTS scene JSON",
        # 0072 — Plan 153: the DM's run note on a monster
        "ALTER TABLE monster_stat_blocks ADD COLUMN IF NOT EXISTS run_note VARCHAR(600)",
        # 0073 — Plan 160: lamps the DM has lit
        "ALTER TABLE table_states ADD COLUMN IF NOT EXISTS lamp_glow JSON",
        # 0075 — Plan 162: a switch for turn calls, map looks, the set-aside tray
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS player_calls BOOLEAN DEFAULT TRUE",
        "ALTER TABLE table_states ADD COLUMN IF NOT EXISTS map_dress JSON",
        "ALTER TABLE table_states ADD COLUMN IF NOT EXISTS aside_label VARCHAR(24)",
        # 0035 — 2024 PHB recovery numbers (Paladin CD 2 uses; the
        # regain-one-on-short-rest pattern for CD + Second Wind).
        # seed_catalog() only fires on an empty table, so already-seeded
        # DuckDB files need the same data fix the Alembic migration applies.
        (
            "UPDATE class_features SET uses_formula = 'FIXED_2' "
            "WHERE name = 'Channel Divinity (Paladin)' "
            "AND character_class = 'PALADIN' AND uses_formula = 'FIXED_1'"
        ),
        (
            "UPDATE class_features SET recovery = 'SHORT_ONE' "
            "WHERE recovery = 'SHORT' AND name IN "
            "('Channel Divinity (Paladin)', 'Channel Divinity', 'Second Wind')"
        ),
        # 0036 — Session-6 subclass counters (mirrors the Alembic inserts;
        # descriptions intentionally abbreviated here — the full copy lives in
        # class_features_2024.py and the Postgres migration).
        (
            "INSERT INTO class_features (id, name, character_class, subclass, "
            "level_acquired, recovery, uses_formula, description, source) "
            "SELECT uuid(), 'Psionic Energy Dice', 'ROGUE', 'Soulknife', 3, "
            "'SHORT_ONE', 'PROF_X2', 'Pool of 2 x proficiency bonus d6s. 2024 RAW: "
            "regain one die on a short rest, all on a long rest.', "
            "'SRD 5.5e / 2024 PHB' WHERE NOT EXISTS "
            "(SELECT 1 FROM class_features WHERE name = 'Psionic Energy Dice')"
        ),
        (
            "INSERT INTO class_features (id, name, character_class, subclass, "
            "level_acquired, recovery, uses_formula, description, source) "
            "SELECT uuid(), 'Star Map — Free Guiding Bolt', 'DRUID', 'Circle of Stars', 3, "
            "'LONG', 'PROF_BONUS', 'Cast Guiding Bolt without a spell slot, "
            "proficiency-bonus times per long rest.', "
            "'SRD 5.5e / 2024 PHB' WHERE NOT EXISTS "
            "(SELECT 1 FROM class_features WHERE name = 'Star Map — Free Guiding Bolt')"
        ),
    ]
    with engine.begin() as conn:
        for stmt in patches:
            conn.execute(text(stmt))
    relax_duckdb_indexes(engine)


# DuckDB turns an UPDATE of an indexed column into delete + insert, which its
# foreign keys refuse while other rows point at the row (DuckDB's documented FK
# limitation). The player-link token is indexed, so "Reset link" failed locally
# for any PC with features or spells (Plan 128). The token is 16 random bytes (128 bits)
# looked up by the service, so DuckDB (local dev and tests) goes without the
# index; Postgres keeps its unique index from migration 0057.
_DUCKDB_INDEX_DROPS = ("DROP INDEX IF EXISTS ix_player_characters_play_token",)


def relax_duckdb_indexes(engine) -> None:
    """Drop the DuckDB indexes that block updates on referenced rows (see above).

    Args:
        engine: A DuckDB engine (local dev file or the in-memory test database).
    """
    with engine.begin() as conn:
        for stmt in _DUCKDB_INDEX_DROPS:
            conn.execute(text(stmt))


def get_session() -> Generator[Session, None, None]:
    """Yield a managed database session.

    Intended for use as a context manager::

        with get_session() as session:
            ...

    Yields:
        Active SQLModel Session bound to the engine.
    """
    with Session(get_engine()) as session:
        yield session
