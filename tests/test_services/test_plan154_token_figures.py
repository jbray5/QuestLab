"""Plan 154 — a token set up ahead of a fight carries its creature's figure.

A token may name the stat block it stands for. The projection uses that for the
token's figure and art while no combat row stands behind it, and never sends
the stat block's id to a player's screen.
"""

from sqlmodel import Session

import services.session_service as sess_svc
import services.table_service as table_svc
from db.repos.monster_repo import MonsterRepo
from domain.enums import CreatureSize, CreatureType
from domain.monster import MonsterStatBlockCreate
from domain.session import SessionCombatantCreate, SessionCombatStateWrite
from domain.table_state import TableStateUpdate, Token
from tests.test_services.test_table_service import _campaign_and_session, _dm, _make_map


def _monster(db: Session, name: str, model: str, size: CreatureSize = CreatureSize.LARGE):
    return MonsterRepo.create(
        db,
        MonsterStatBlockCreate(
            name=name,
            size=size,
            creature_type=CreatureType.PLANT,
            ac=12,
            hp_average=30,
            hp_formula="4d10+8",
            score_str=14,
            score_dex=10,
            score_con=14,
            score_int=6,
            score_wis=10,
            score_cha=6,
            challenge_rating="1",
            xp=200,
            proficiency_bonus=2,
            model_url=model,
            image_url="https://cdn.test/thing.jpg",
        ),
    )


def test_a_token_takes_its_figure_from_the_stat_block_it_names(duckdb_session: Session):
    dm = _dm()
    campaign, _adv, gs = _campaign_and_session(duckdb_session, dm)
    battle_map = _make_map(duckdb_session, campaign.id, dm)
    thing = _monster(duckdb_session, "Bog Thing", "https://cdn.test/thing.glb")
    table_svc.update_table_state(
        duckdb_session,
        gs.id,
        dm,
        TableStateUpdate(
            active_map_id=battle_map.id,
            tokens=[
                Token(id="t1", kind="monster", label="Bog Thing", monster_id=str(thing.id)),
                Token(id="t2", kind="monster", label="Other", monster_id="not-an-id"),
                Token(id="t3", kind="monster", label="Bare"),
            ],
        ),
    )
    proj = table_svc.get_projection(duckdb_session, gs.id)
    by_id = {t.id: t for t in proj.tokens}
    assert by_id["t1"].model_url == "https://cdn.test/thing.glb"
    assert by_id["t1"].model_height_ft == table_svc.height_ft_for_size(CreatureSize.LARGE)
    assert by_id["t1"].image_url == "https://cdn.test/thing.jpg"
    assert by_id["t2"].model_url is None and by_id["t3"].model_url is None
    # The stat block's id is the DM's: no player screen is sent it.
    assert all(t.monster_id is None for t in proj.tokens)
    assert str(thing.id) not in proj.model_dump_json()
    # The DM's own read still has it.
    raw = table_svc.get_table_state(duckdb_session, gs.id, dm)
    assert raw.tokens[0]["monster_id"] == str(thing.id)


def test_a_combat_row_wins_once_there_is_one(duckdb_session: Session):
    """In a fight the token stands for its row, and the row's stat block gives the figure."""
    dm = _dm()
    campaign, _adv, gs = _campaign_and_session(duckdb_session, dm)
    battle_map = _make_map(duckdb_session, campaign.id, dm)
    named = _monster(duckdb_session, "Bog Thing", "https://cdn.test/named.glb")
    rowed = _monster(duckdb_session, "Bog Thing Elder", "https://cdn.test/rowed.glb")
    table_svc.update_table_state(
        duckdb_session,
        gs.id,
        dm,
        TableStateUpdate(
            active_map_id=battle_map.id,
            tokens=[
                Token(
                    id="t1",
                    kind="monster",
                    ref_id="t1",
                    label="Bog Thing",
                    monster_id=str(named.id),
                )
            ],
        ),
    )
    sess_svc.save_combat_state(
        duckdb_session,
        gs.id,
        dm,
        SessionCombatStateWrite(
            combat_state="running",
            combatants=[
                SessionCombatantCreate(
                    sort_index=0,
                    name="Bog Thing",
                    dex_score=10,
                    initiative_roll=12,
                    hp_current=30,
                    hp_max=30,
                    type="monster",
                    monster_id=rowed.id,
                )
            ],
        ),
    )
    (token,) = table_svc.get_projection(duckdb_session, gs.id).tokens
    assert token.model_url == "https://cdn.test/rowed.glb"
