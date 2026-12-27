"""Plan 162 — table run tools: the switch for turn calls, DM tags, the tray, map looks.

The guards here: with calls switched off nothing can be sent; a DM's tag and round notes
never reach the players' projection; a token set aside stays listed but cannot be moved
by its player; a look belongs to one map.
"""

import pytest
from pydantic import ValidationError
from sqlmodel import Session

import services.player_service as player_svc
import services.session_service as sess_svc
import services.table_service as table_svc
import services.turn_call_service as calls
from domain.map_scene import MapScene
from domain.session import SessionUpdate
from domain.table_state import TableStateUpdate, Token
from tests.test_services.test_plan161_turn_calls import Fight
from tests.test_services.test_table_service import _make_map


def _tokens(f: Fight) -> list[dict]:
    return table_svc.get_table_state(f.db, f.gs.id, f.dm).tokens


def _write(f: Fight, tokens: list[dict]) -> None:
    table_svc.update_table_state(
        f.db, f.gs.id, f.dm, TableStateUpdate(tokens=[Token(**t) for t in tokens])
    )


def _seen(f: Fight) -> str:
    """Everything a player's screen is sent, as text."""
    return table_svc.get_projection(f.db, f.gs.id).model_dump_json()


class TestTheSwitch:
    """Turn calls can be switched off for a session."""

    def _off(self, f: Fight):
        return sess_svc.update_session(f.db, f.gs.id, f.dm, SessionUpdate(player_calls=False))

    def test_on_by_default(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        assert player_svc.combat_state(duckdb_session, f.pc.id)["calls"] is True
        assert f.swing().status == "waiting"

    def test_off_nothing_is_sent_and_nothing_is_offered(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        self._off(f)
        assert player_svc.combat_state(duckdb_session, f.pc.id)["calls"] is False
        assert calls.targets_for(duckdb_session, f.pc.id) == []
        with pytest.raises(PermissionError):
            f.swing()

    def test_switching_off_answers_what_was_waiting(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        self._off(f)
        assert calls.list_for_dm(duckdb_session, f.gs.id, f.dm) == []
        [mine] = [c for c in calls.list_for_player(duckdb_session, f.pc.id) if c.id == sent.id]
        assert mine.status == "refused"
        assert f.hp(f.wolf) == 10

    def test_back_on(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        self._off(f)
        sess_svc.update_session(f.db, f.gs.id, f.dm, SessionUpdate(player_calls=True))
        assert f.swing().status == "waiting"

    def test_null_is_not_an_answer(self):
        with pytest.raises(ValidationError):
            SessionUpdate(player_calls=None)

    def test_moving_is_untouched(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        self._off(f)
        moved = player_svc.move_own_token(duckdb_session, f.pc.id, f.gs.id, 40, 40)
        assert (moved["x"], moved["y"]) == (40.0, 40.0)


class TestTheDmsTag:
    """A tag on a token is for the DM's screens only."""

    def test_never_in_the_projection(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        tokens = _tokens(f)
        for t in tokens:
            if t["id"] == "w1":
                t["dm_tag"] = "with Zebediah"
        _write(f, tokens)
        assert next(t for t in _tokens(f) if t["id"] == "w1")["dm_tag"] == "with Zebediah"
        seen = _seen(f)
        assert "Zebediah" not in seen
        assert all(t.dm_tag is None for t in table_svc.get_projection(f.db, f.gs.id).tokens)

    def test_a_renamed_token_keeps_its_new_name(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        tokens = _tokens(f)
        for t in tokens:
            if t["id"] == "w1":
                t["label"] = "The grey one"
        _write(f, tokens)
        labels = [t.label for t in table_svc.get_projection(f.db, f.gs.id).tokens]
        assert "The grey one" in labels


class TestSetAside:
    """A token set aside is off the board and in a tray every screen shows."""

    def _aside(self, f: Fight, on=True):
        tokens = _tokens(f)
        for t in tokens:
            if t["id"] == "p1":
                t["aside"] = on
        _write(f, tokens)

    def test_listed_with_the_trays_name(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(aside_label=" Resting "))
        self._aside(f)
        seen = table_svc.get_projection(f.db, f.gs.id)
        assert seen.aside_label == "Resting"
        assert next(t for t in seen.tokens if t.id == "p1").aside is True

    def test_its_player_cannot_move_it_until_it_is_back(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        self._aside(f)
        with pytest.raises(ValueError, match="off the board"):
            player_svc.move_own_token(duckdb_session, f.pc.id, f.gs.id, 40, 40)
        self._aside(f, on=False)
        assert player_svc.move_own_token(duckdb_session, f.pc.id, f.gs.id, 40, 40)["x"] == 40.0


class TestAMapsDress:
    """A look, a filled mark and round notes belong to the map on the table."""

    def test_the_look_and_the_mark_reach_the_players(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(look="lines", mark=True))
        seen = table_svc.get_projection(f.db, f.gs.id)
        assert (seen.look, seen.mark) == ("lines", True)

    def test_off_again(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(look="lines"))
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(look=None))
        assert table_svc.get_projection(f.db, f.gs.id).look is None
        assert table_svc.get_table_state(f.db, f.gs.id, f.dm).map_dress == {}

    def test_another_map_is_drawn_as_it_is(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(look="lines"))
        first = table_svc.get_table_state(f.db, f.gs.id, f.dm).active_map_id
        campaign_id = sess_svc.get_campaign_id_for_adventure(f.db, f.gs.adventure_id)
        other = _make_map(f.db, campaign_id, f.dm)
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(active_map_id=other.id))
        assert table_svc.get_projection(f.db, f.gs.id).look is None
        table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(active_map_id=first))
        assert table_svc.get_projection(f.db, f.gs.id).look == "lines"

    def test_an_unknown_look_is_refused(self):
        with pytest.raises(ValidationError):
            TableStateUpdate(look="sepia")

    def test_round_notes_stay_with_the_dm(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        table_svc.update_table_state(
            f.db, f.gs.id, f.dm, TableStateUpdate(round_notes={"3": "plus zebra", "4": " "})
        )
        state = table_svc.get_table_state(f.db, f.gs.id, f.dm)
        [dress] = state.map_dress.values()
        assert dress.rounds == {"3": "plus zebra"}
        seen = _seen(f)
        assert "zebra" not in seen and "rounds" not in seen

    def test_round_notes_are_short_and_numbered(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        for bad in ({"three": "x"}, {"3": "x" * 25}, {"0": "x"}):
            with pytest.raises(ValueError):
                table_svc.update_table_state(f.db, f.gs.id, f.dm, TableStateUpdate(round_notes=bad))


class TestAWaitingTokenTakenAway:
    """A token the players were never shown can be removed without ever reaching them."""

    def test_removed_before_it_is_shown(self, duckdb_session: Session):
        f = Fight(duckdb_session, hold_second=True)
        assert "w2" not in [t.id for t in table_svc.get_projection(f.db, f.gs.id).tokens]
        _write(f, [t for t in _tokens(f) if t["id"] != "w2"])
        assert "w2" not in [t["id"] for t in _tokens(f)]
        assert "w2" not in [t.id for t in table_svc.get_projection(f.db, f.gs.id).tokens]


class TestScenePieces:
    """A lamp's make and its carved panels, and the ring dress, are ordinary scene data."""

    def test_a_silver_lamp_with_two_panels(self):
        scene = MapScene.model_validate(
            {"lamps": [{"u": 0.5, "v": 0.5, "make": "silver", "marks": 2, "unlit": True}]}
        )
        assert (scene.lamps[0].make, scene.lamps[0].marks) == ("silver", 2)

    def test_an_unknown_make_or_too_many_panels_is_refused(self):
        with pytest.raises(ValidationError):
            MapScene.model_validate({"lamps": [{"u": 0.5, "v": 0.5, "make": "gold"}]})
        with pytest.raises(ValidationError):
            MapScene.model_validate({"lamps": [{"u": 0.5, "v": 0.5, "marks": 3}]})

    def test_a_lamp_says_nothing_new_by_default(self):
        lamp = MapScene.model_validate({"lamps": [{"u": 0.5, "v": 0.5}]}).lamps[0]
        assert (lamp.make, lamp.marks) == (None, 0)
