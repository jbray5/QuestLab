"""Plan 153 — tokens the players have not been shown yet.

A token with a stage is on the DM's screens only. These tests are the guard that
nothing about it reaches a player: not the token, not its row in the turn order,
not its name on a phone or in a turn event, until the DM shows it.
"""

import queue
import uuid

import pytest
from sqlmodel import Session

import services.player_service as play_svc
import services.session_service as sess_svc
import services.table_service as table_svc
from domain.battle_map import BattleMapCreate
from domain.session import (
    SessionCombatantCreate,
    SessionCombatantUpdate,
    SessionCombatStateWrite,
)
from domain.table_state import TableStateUpdate, Token
from integrations.event_bus import event_bus
from services import battle_map_service as map_svc
from services import table_stage
from tests.test_services.test_table_service import _campaign_and_session, _dm, _make_map, _make_pc


def _row(i: int, name: str, pc=None) -> SessionCombatantCreate:
    return SessionCombatantCreate(
        sort_index=i,
        name=name,
        dex_score=10,
        initiative_roll=20 - i,
        hp_current=10,
        hp_max=10,
        type="pc" if pc is not None else "monster",
        character_id=pc.id if pc is not None else None,
    )


def _table(db: Session, with_pc: bool = True):
    """A session on a map with the party's token down, and its DM."""
    dm = _dm()
    campaign, _adv, gs = _campaign_and_session(db, dm)
    battle_map = _make_map(db, campaign.id, dm)
    pc = _make_pc(db, campaign.id, dm) if with_pc else None
    return dm, campaign, gs, battle_map, pc


def _set_tokens(db, gs, dm, battle_map, tokens):
    return table_svc.update_table_state(
        db, gs.id, dm, TableStateUpdate(active_map_id=battle_map.id, tokens=tokens)
    )


def _wolf(i: int, stage: str | None = "held", **more) -> Token:
    return Token(
        id=f"t{i}",
        kind="monster",
        ref_id=f"t{i}",
        label="Wolf",
        x=100 * i,
        y=50,
        stage=stage,
        **more,
    )


class TestNotSentUntilShown:
    """A waiting token is absent from the projection, not flagged in it."""

    def test_waiting_tokens_are_not_in_the_projection(self, duckdb_session: Session):
        dm, _c, gs, battle_map, pc = _table(duckdb_session)
        _set_tokens(
            duckdb_session,
            gs,
            dm,
            battle_map,
            [
                Token(id="pc1", kind="pc", ref_id=str(pc.id), label="Willa", x=5, y=5),
                _wolf(1, group="pack", effects=["Large"]),
                _wolf(2, stage="tray"),
            ],
        )
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert [t.id for t in proj.tokens] == ["pc1"]
        blob = proj.model_dump_json()
        for word in ("Wolf", "pack", "Large", '"t1"', '"t2"', "held", "tray"):
            assert word not in blob
        # The DM still reads every one of them.
        raw = table_svc.get_table_state(duckdb_session, gs.id, dm)
        assert [t.get("stage") for t in raw.tokens] == [None, "held", "tray"]

    def test_a_stage_this_code_does_not_know_still_keeps_it_back(self, duckdb_session: Session):
        """Fail closed: a stored value from some other version is never shown."""
        from db.repos.table_state_repo import TableStateRepo

        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1, stage=None)])
        state = TableStateRepo.get_by_session(duckdb_session, gs.id)
        state.tokens = [{**state.tokens[0], "stage": "somewhere"}]
        TableStateRepo.save(duckdb_session, state)
        assert table_svc.get_projection(duckdb_session, gs.id).tokens == []

    def test_only_the_two_stages_can_be_written(self):
        with pytest.raises(ValueError):
            Token(id="x", stage="shown")

    def test_its_row_is_out_of_the_turn_order(self, duckdb_session: Session):
        """While a fight runs: no name, no glow, no "down" mark for a waiting token's row."""
        dm, _c, gs, battle_map, pc = _table(duckdb_session)
        _set_tokens(
            duckdb_session,
            gs,
            dm,
            battle_map,
            [
                Token(id="pc1", kind="pc", ref_id=str(pc.id), label="Willa"),
                _wolf(1),
                _wolf(2),
                Token(id="b1", kind="monster", ref_id="b1", label="Bandit"),
            ],
        )
        saved = sess_svc.save_combat_state(
            duckdb_session,
            gs.id,
            dm,
            SessionCombatStateWrite(
                combat_state="running",
                combatants=[
                    _row(0, "Wolf 1"),
                    _row(1, "Willa", pc),
                    _row(2, "Wolf 2"),
                    _row(3, "Bandit"),
                ],
            ),
        )
        wolves = [c for c in saved.combatants if c.name.startswith("Wolf")]
        sess_svc.update_combatant(
            duckdb_session,
            gs.id,
            wolves[1].id,
            dm,
            SessionCombatantUpdate(hp_current=0, defeated=True),
        )
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert [e.name for e in proj.initiative] == ["Willa", "Bandit"]
        # A wolf is up, and one is down: the players' screens say neither.
        assert proj.active_token_ref is None
        assert proj.defeated_refs == []
        assert not any(e.active for e in proj.initiative)
        assert "Wolf" not in proj.model_dump_json()

    def test_one_waiting_token_keeps_one_row_back(self, duckdb_session: Session):
        """Two of a kind, one shown: one name in the order, not none and not both."""
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1, stage=None), _wolf(2)])
        sess_svc.save_combat_state(
            duckdb_session,
            gs.id,
            dm,
            SessionCombatStateWrite(
                combat_state="running", combatants=[_row(0, "Wolf 1"), _row(1, "Wolf 2")]
            ),
        )
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert [e.name for e in proj.initiative] == ["Wolf 1"]
        assert [t.label for t in proj.tokens] == ["Wolf 1"]
        assert proj.tokens[0].ref_id == proj.initiative[0].ref

    def test_a_waiting_token_with_no_reference_still_keeps_its_row_back(self):
        """Set up by hand before any fight: paired by name, so the row never shows first."""

        class Row:
            def __init__(self, name):
                self.id, self.name, self.character_id = uuid.uuid4(), name, None

        rows = [Row("Wolf 1"), Row("Wolf 2"), Row("Bandit")]
        tokens = [
            {"id": "a", "kind": "monster", "label": "Wolf", "stage": "tray"},
            {"id": "b", "kind": "monster", "label": "Bandit"},
        ]
        assert table_stage.unshown_combatants(tokens, rows) == {str(rows[0].id)}


class TestPhonesAndTurnEvents:
    """The players' phones learn nothing either."""

    def _fight(self, db: Session):
        dm, _c, gs, battle_map, pc = _table(db)
        _set_tokens(
            db,
            gs,
            dm,
            battle_map,
            [Token(id="pc1", kind="pc", ref_id=str(pc.id), label="Willa"), _wolf(1)],
        )
        sess_svc.save_combat_state(
            db,
            gs.id,
            dm,
            SessionCombatStateWrite(
                combat_state="running", combatants=[_row(0, "Wolf"), _row(1, "Willa", pc)]
            ),
        )
        return dm, gs, pc

    def test_the_phone_order_leaves_it_out(self, duckdb_session: Session):
        _dm_email, _gs, pc = self._fight(duckdb_session)
        state = play_svc.turn_state(duckdb_session, pc.id)
        assert state["active"] is False
        assert state["active_combatant_name"] is None
        assert [o["name"] for o in state["order"]] == ["Willa"]
        assert "Wolf" not in str(state)

    def test_turn_events_do_not_name_it(self, duckdb_session: Session):
        """Going back round to a waiting creature's turn tells the phones nobody's name."""
        dm, gs, pc = self._fight(duckdb_session)
        sess_svc.advance_combat_turn(duckdb_session, gs.id, dm)  # Willa
        sub = event_bus.subscribe([f"pc:{pc.id}"])
        try:
            sess_svc.advance_combat_turn(duckdb_session, gs.id, dm)  # the wolf again
            seen = []
            while True:
                try:
                    seen.append(sub.get_nowait())
                except queue.Empty:
                    break
        finally:
            event_bus.unsubscribe([f"pc:{pc.id}"], sub)
        assert seen, "the phone is still told the turn moved on"
        assert "Wolf" not in str(seen)

    def test_no_hit_plays_for_it_on_the_table(self, duckdb_session: Session):
        """The DM marks damage on a waiting creature: the players' screens get no effect for it."""
        from services.session_service import load_combat_state

        dm, gs, _pc = self._fight(duckdb_session)
        wolf = next(
            c for c in load_combat_state(duckdb_session, gs.id, dm).combatants if c.name == "Wolf"
        )
        sub = event_bus.subscribe([f"table:{gs.id}"])
        try:
            sess_svc.update_combatant(
                duckdb_session, gs.id, wolf.id, dm, SessionCombatantUpdate(hp_current=0)
            )
            seen = []
            while True:
                try:
                    seen.append(sub.get_nowait())
                except queue.Empty:
                    break
        finally:
            event_bus.unsubscribe([f"table:{gs.id}"], sub)
        assert not [e for e in seen if e.get("type") == "table.fx"]

    def test_shown_again_the_name_is_back(self, duckdb_session: Session):
        dm, gs, pc = self._fight(duckdb_session)
        table_svc.show_tokens(duckdb_session, gs.id, dm)
        state = play_svc.turn_state(duckdb_session, pc.id)
        assert state["active_combatant_name"] == "Wolf"
        assert [o["name"] for o in state["order"]] == ["Wolf", "Willa"]


class TestShowing:
    """One action puts a set-up scene on every screen."""

    def test_show_all_on_this_map(self, duckdb_session: Session):
        dm, campaign, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        other = _make_map(duckdb_session, campaign.id, dm, name="Cellar")
        _set_tokens(
            duckdb_session,
            gs,
            dm,
            battle_map,
            [
                _wolf(1, floor=str(battle_map.id)),
                _wolf(2, floor=str(battle_map.id)),
                _wolf(3, floor=str(other.id)),
                _wolf(4, stage="tray"),
            ],
        )
        raw = table_svc.show_tokens(duckdb_session, gs.id, dm)
        stages = {t["id"]: t.get("stage") for t in raw.tokens}
        # The one set up for another map and the one in the tray go on waiting.
        assert stages == {"t1": None, "t2": None, "t3": "held", "t4": "tray"}
        # On a map without floors a shown token is a token like any other.
        assert {t["id"]: t.get("floor") for t in raw.tokens}["t1"] is None
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert sorted(t.id for t in proj.tokens) == ["t1", "t2"]

    def test_show_one_group_or_one_token(self, duckdb_session: Session):
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(
            duckdb_session,
            gs,
            dm,
            battle_map,
            [_wolf(1, group="pack"), _wolf(2, group="pack"), _wolf(3), _wolf(4)],
        )
        table_svc.show_tokens(duckdb_session, gs.id, dm, group="pack")
        assert sorted(t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens) == [
            "t1",
            "t2",
        ]
        table_svc.show_tokens(duckdb_session, gs.id, dm, ids=["t4"])
        assert sorted(t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens) == [
            "t1",
            "t2",
            "t4",
        ]

    def test_only_the_dm_shows(self, duckdb_session: Session):
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1)])
        with pytest.raises(PermissionError):
            table_svc.show_tokens(duckdb_session, gs.id, _dm())
        assert table_svc.get_projection(duckdb_session, gs.id).tokens == []


class TestTheTray:
    """A token with no place yet is dropped in by hand."""

    def test_it_appears_where_it_is_dropped_and_not_before(self, duckdb_session: Session):
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1, stage="tray")])
        assert table_svc.get_projection(duckdb_session, gs.id).tokens == []
        table_svc.place_token(duckdb_session, gs.id, dm, "t1", 640, 99999)
        (token,) = table_svc.get_projection(duckdb_session, gs.id).tokens
        # Never off the edge of the picture.
        assert (token.id, token.x, token.y) == ("t1", 640, battle_map.height)

    def test_it_can_land_still_waiting(self, duckdb_session: Session):
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1, stage="tray")])
        raw = table_svc.place_token(duckdb_session, gs.id, dm, "t1", 10, 10, keep_back=True)
        assert raw.tokens[0]["stage"] == "held"
        assert raw.tokens[0]["floor"] == str(battle_map.id)
        assert table_svc.get_projection(duckdb_session, gs.id).tokens == []

    def test_only_a_tray_token_can_be_placed(self, duckdb_session: Session):
        dm, _c, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        _set_tokens(duckdb_session, gs, dm, battle_map, [_wolf(1)])
        with pytest.raises(ValueError):
            table_svc.place_token(duckdb_session, gs.id, dm, "t1", 10, 10)
        with pytest.raises(ValueError):
            table_svc.place_token(duckdb_session, gs.id, dm, "nope", 10, 10)


class TestSetUpOnOneMap:
    """A waiting token stays where it was put while the table goes elsewhere."""

    def test_a_map_change_does_not_move_it(self, duckdb_session: Session):
        dm, campaign, gs, battle_map, _pc = _table(duckdb_session, with_pc=False)
        big = map_svc.create_map(
            duckdb_session,
            campaign.id,
            dm,
            BattleMapCreate(
                name="Road", image_url="https://blob.example/r.jpg", width=4000, height=2800
            ),
        )
        _set_tokens(
            duckdb_session,
            gs,
            dm,
            battle_map,
            [
                Token(id="free", kind="custom", label="Cart", x=1000, y=700),
                Token(
                    id="set",
                    kind="monster",
                    label="Wolf",
                    x=1000,
                    y=700,
                    stage="held",
                    floor=str(big.id),
                ),
            ],
        )
        raw = table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=big.id)
        )
        spots = {t["id"]: (t["x"], t["y"]) for t in raw.tokens}
        # The cart came along by fraction; the wolf is where it was set up.
        assert spots == {"free": (2000, 1400), "set": (1000, 700)}
        assert {t["id"]: t.get("floor") for t in raw.tokens}["set"] == str(big.id)


class TestMonstersStayOnTheirMap:
    """Changing maps takes the party along and leaves a shown monster where it stood."""

    def _two_maps(self, db):
        dm, campaign, gs, first, pc = _table(db)
        second = _make_map(db, campaign.id, dm)
        _set_tokens(
            db,
            gs,
            dm,
            first,
            [
                Token(id="pc1", kind="pc", ref_id=str(pc.id), label="Rook", x=5, y=5),
                Token(id="friend", kind="custom", label="Guide", x=9, y=9),
                _wolf(1, stage=None),
                _wolf(2),
                _wolf(3, stage="tray"),
            ],
        )
        return dm, gs, first, second

    def test_a_shown_monster_does_not_follow_the_table(self, duckdb_session: Session):
        dm, gs, first, second = self._two_maps(duckdb_session)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=second.id)
        )
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert sorted(t.id for t in proj.tokens) == ["friend", "pc1"]
        assert "Wolf" not in proj.model_dump_json()
        raw = {t["id"]: t for t in table_svc.get_table_state(duckdb_session, gs.id, dm).tokens}
        assert (raw["t1"]["stage"], raw["t1"]["floor"]) == ("held", str(first.id))
        assert (raw["t1"]["x"], raw["t1"]["y"]) == (100, 50)
        assert raw["t2"]["stage"] == "held" and raw["t3"]["stage"] == "tray"
        assert raw["pc1"].get("stage") is None and raw["friend"].get("stage") is None

    def test_back_on_its_map_it_waits_for_one_click(self, duckdb_session: Session):
        dm, gs, first, second = self._two_maps(duckdb_session)
        for target in (second, first):
            table_svc.update_table_state(
                duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=target.id)
            )
        assert "t1" not in [t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens]
        table_svc.show_tokens(duckdb_session, gs.id, dm, ids=["t1"])
        assert "t1" in [t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens]

    def test_a_caller_that_sets_the_tokens_itself_is_left_alone(self, duckdb_session: Session):
        dm, gs, _first, second = self._two_maps(duckdb_session)
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(active_map_id=second.id, tokens=[_wolf(7, stage=None)]),
        )
        assert [t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens] == ["t7"]

    def test_between_floors_of_one_map_nothing_is_held_back(self, duckdb_session: Session):
        dm, campaign, gs, ground, _pc = _table(duckdb_session)
        upper = map_svc.create_map(
            duckdb_session,
            campaign.id,
            dm,
            BattleMapCreate(
                name="Loft",
                image_url="https://blob.example/loft.jpg",
                width=2000,
                height=1400,
                grid_size=140,
                board_id=ground.id,
            ),
        )
        _set_tokens(duckdb_session, gs, dm, ground, [_wolf(1, stage=None, floor=str(ground.id))])
        for target in (upper, ground):
            table_svc.update_table_state(
                duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=target.id)
            )
        raw = table_svc.get_table_state(duckdb_session, gs.id, dm).tokens
        assert raw[0].get("stage") is None
        assert [t.id for t in table_svc.get_projection(duckdb_session, gs.id).tokens] == ["t1"]

    def test_left_behind_keeps_a_floor_of_the_map_it_leaves(self):
        out = table_stage.left_behind(
            [
                {"id": "a", "kind": "monster", "floor": "f2"},
                {"id": "b", "kind": "monster", "floor": "elsewhere"},
                {"id": "c", "kind": "pc"},
            ],
            "f1",
            ["f1", "f2"],
        )
        assert [(t.get("stage"), t.get("floor")) for t in out] == [
            ("held", "f2"),
            ("held", "f1"),
            (None, None),
        ]
