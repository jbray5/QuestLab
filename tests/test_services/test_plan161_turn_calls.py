"""Plan 161 — turn calls: a player says what they do, the DM rules on it.

These tests are the guard on the one rule: nothing a player sends changes the game until
the DM allows it. They also hold the player-side reads to names and outcomes only, and keep
a creature the players have not been shown out of every answer a phone can get.
"""

import uuid

import pytest
from sqlmodel import Session

import services.character_service as char_svc
import services.session_service as sess_svc
import services.table_service as table_svc
import services.turn_call_service as calls
from db.repos.character_repo import CharacterRepo
from db.repos.session_repo import SessionCombatantRepo
from db.repos.spell_repo import SpellRepo
from domain.character import CharacterSpellCreate, NoSpellSlotError
from domain.enums import CharacterClass
from domain.session import SessionCombatantCreate, SessionCombatStateWrite
from domain.spell import SpellCreate
from domain.table_state import TableStateUpdate, Token
from domain.turn_call import RuledTarget, TurnCallCreate, TurnCallRuling
from services import feature_service, spellcasting_service
from tests.test_services.test_table_service import _campaign_and_session, _dm, _make_map


def _pc(db: Session, campaign_id, dm, name="Willa", cls=CharacterClass.FIGHTER, hp=24):
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name=name,
        race="Human",
        character_class=cls,
        level=3,
        score_str=14,
        score_dex=14,
        score_con=14,
        score_int=16,
        score_wis=10,
        score_cha=10,
        hp_max=24,
        hp_current=hp,
        ac=15,
        speed=30,
    )


def _row(i: int, name: str, pc=None, hp=10) -> SessionCombatantCreate:
    return SessionCombatantCreate(
        sort_index=i,
        name=name,
        dex_score=10,
        initiative_roll=20 - i,
        hp_current=pc.hp_current if pc is not None else hp,
        hp_max=pc.hp_max if pc is not None else hp,
        type="pc" if pc is not None else "monster",
        ac=None if pc is not None else 13,
        character_id=pc.id if pc is not None else None,
    )


class Fight:
    """A running fight: Willa (up first), a friend, two wolves."""

    def __init__(self, db: Session, cls=CharacterClass.FIGHTER, friend_hp=24, hold_second=False):
        self.db = db
        self.dm = _dm()
        campaign, _adv, self.gs = _campaign_and_session(db, self.dm)
        self.pc = _pc(db, campaign.id, self.dm, cls=cls)
        self.friend = _pc(db, campaign.id, self.dm, name="Thane", hp=friend_hp)
        battle_map = _make_map(db, campaign.id, self.dm)
        table_svc.update_table_state(
            db,
            self.gs.id,
            self.dm,
            TableStateUpdate(
                active_map_id=battle_map.id,
                tokens=[
                    Token(id="p1", kind="pc", ref_id=str(self.pc.id), label="Willa"),
                    Token(id="p2", kind="pc", ref_id=str(self.friend.id), label="Thane"),
                    Token(id="w1", kind="monster", ref_id="w1", label="Wolf"),
                    Token(
                        id="w2",
                        kind="monster",
                        ref_id="w2",
                        label="Wolf",
                        stage="held" if hold_second else None,
                    ),
                ],
            ),
        )
        saved = sess_svc.save_combat_state(
            db,
            self.gs.id,
            self.dm,
            SessionCombatStateWrite(
                combat_state="running",
                combatants=[
                    _row(0, "Willa", self.pc),
                    _row(1, "Wolf 1"),
                    _row(2, "Thane", self.friend),
                    _row(3, "Wolf 2"),
                ],
            ),
        )
        by_name = {c.name: c for c in saved.combatants}
        self.mine, self.wolf, self.other = by_name["Willa"], by_name["Wolf 1"], by_name["Wolf 2"]
        self.friend_row = by_name["Thane"]
        self.active = saved.active_combatant_id

    def hp(self, row) -> int:
        return SessionCombatantRepo.get_by_id(self.db, row.id).hp_current

    def swing(self, amount=7, target=None, **more) -> "calls.TurnCallView":
        return calls.send(
            self.db,
            self.pc.id,
            TurnCallCreate(
                name="Longsword",
                kind="weapon",
                target_ids=[(target or self.wolf).id],
                attack_total=17,
                attack_die=12,
                amount=amount,
                effect="damage",
                damage_type="slashing",
                **more,
            ),
        )

    def rule(self, call_id, **ruling):
        return calls.rule(self.db, self.gs.id, call_id, self.dm, TurnCallRuling(**ruling))


class TestSending:
    """A call is a request and nothing more."""

    def test_the_first_row_is_up(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        assert f.active == f.mine.id

    def test_sending_changes_nothing(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        assert sent.status == "waiting"
        assert f.hp(f.wolf) == 10
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert waiting.character_name == "Willa" and waiting.amount == 7
        assert (waiting.targets[0].ac, waiting.targets[0].hp_current) == (13, 10)

    def test_not_on_someone_elses_turn_unless_it_is_a_reaction(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sess_svc.advance_combat_turn(duckdb_session, f.gs.id, f.dm)
        with pytest.raises(PermissionError):
            f.swing()
        late = f.swing(cost="reaction")
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert waiting.id == late.id and waiting.off_turn is True

    def test_no_fight_no_call(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sess_svc.clear_combat_state(duckdb_session, f.gs.id, f.dm)
        assert calls.targets_for(duckdb_session, f.pc.id) == []
        with pytest.raises(PermissionError):
            f.swing()

    def test_a_phone_cannot_flood_the_dm(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        for _ in range(calls.WAITING_CAP):
            f.swing()
        with pytest.raises(ValueError):
            f.swing()

    def test_an_amount_without_an_effect_is_dropped(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = calls.send(
            duckdb_session, f.pc.id, TurnCallCreate(name="Dash", kind="basic", amount=9)
        )
        assert sent.amount is None and sent.effect == "none"


class TestRuling:
    """Only the DM's ruling moves hit points."""

    def test_allowed_as_sent(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        ruled = f.rule(sent.id, allow=True)
        assert ruled.status == "allowed"
        assert f.hp(f.wolf) == 3
        [mine] = calls.list_for_player(duckdb_session, f.pc.id)
        assert (mine.status, mine.changed) == ("allowed", False)
        assert [(r.name, r.amount) for r in mine.result] == [("Wolf 1", 7)]
        assert calls.list_for_dm(duckdb_session, f.gs.id, f.dm) == []

    def test_the_dm_changes_who_and_how_much(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        f.rule(sent.id, allow=True, targets=[RuledTarget(id=f.other.id, amount=4)], dm_note="Cover")
        assert (f.hp(f.wolf), f.hp(f.other)) == (10, 6)
        [mine] = calls.list_for_player(duckdb_session, f.pc.id)
        assert mine.changed is True and mine.dm_note == "Cover"
        assert [(r.name, r.amount) for r in mine.result] == [("Wolf 2", 4)]

    def test_a_miss_applies_nothing(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        f.rule(sent.id, allow=True, effect="none")
        assert f.hp(f.wolf) == 10
        [mine] = calls.list_for_player(duckdb_session, f.pc.id)
        assert mine.status == "allowed" and mine.result[0].amount == 0

    def test_refused_and_answered_once(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        f.rule(sent.id, allow=False, dm_note="Out of reach")
        assert f.hp(f.wolf) == 10
        [mine] = calls.list_for_player(duckdb_session, f.pc.id)
        assert (mine.status, mine.dm_note) == ("refused", "Out of reach")
        with pytest.raises(calls.CallAnsweredError):
            f.rule(sent.id, allow=True)
        assert f.hp(f.wolf) == 10

    def test_only_the_campaigns_dm_rules(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        with pytest.raises(PermissionError):
            calls.rule(duckdb_session, f.gs.id, sent.id, _dm(), TurnCallRuling(allow=True))
        with pytest.raises(PermissionError):
            calls.list_for_dm(duckdb_session, f.gs.id, _dm())
        assert f.hp(f.wolf) == 10

    def test_a_call_of_another_session_is_not_found(self, duckdb_session: Session):
        f, g = Fight(duckdb_session), Fight(duckdb_session)
        sent = f.swing()
        with pytest.raises(LookupError):
            calls.rule(duckdb_session, g.gs.id, sent.id, g.dm, TurnCallRuling(allow=True))

    def test_damage_never_goes_below_zero_and_downs_the_target(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        f.rule(f.swing(amount=40).id, allow=True)
        row = SessionCombatantRepo.get_by_id(duckdb_session, f.wolf.id)
        assert (row.hp_current, row.defeated) == (0, True)

    def test_healing_a_friend_lands_on_the_sheet(self, duckdb_session: Session):
        f = Fight(duckdb_session, friend_hp=10)
        sent = calls.send(
            duckdb_session,
            f.pc.id,
            TurnCallCreate(
                name="Second Wind for Thane",
                kind="heal",
                target_ids=[f.friend_row.id],
                amount=30,
                effect="heal",
            ),
        )
        assert CharacterRepo.get_by_id(duckdb_session, f.friend.id).hp_current == 10
        f.rule(sent.id, allow=True)
        assert CharacterRepo.get_by_id(duckdb_session, f.friend.id).hp_current == 24
        assert f.hp(f.friend_row) == 24

    def test_a_target_that_left_stops_the_ruling(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        sess_svc.remove_combatant(duckdb_session, f.gs.id, f.wolf.id, f.dm)
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert waiting.targets[0].present is False
        with pytest.raises(ValueError):
            f.rule(sent.id, allow=True)
        f.rule(sent.id, allow=True, targets=[RuledTarget(id=f.other.id, amount=7)])
        assert f.hp(f.other) == 3

    def test_the_end_of_the_fight_closes_what_is_waiting(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        f.swing()
        sess_svc.clear_combat_state(duckdb_session, f.gs.id, f.dm)
        assert calls.list_for_dm(duckdb_session, f.gs.id, f.dm) == []
        [mine] = calls.list_for_player(duckdb_session, f.pc.id)
        assert (mine.status, mine.dm_note) == ("refused", "The fight ended.")


class TestWhatAPhoneSees:
    """Names and outcomes; never a hit point, an armour class or an unseen creature."""

    def test_no_hit_points_or_armour_class(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        f.rule(f.swing().id, allow=True)
        f.swing()
        blob = " ".join(c.model_dump_json() for c in calls.list_for_player(duckdb_session, f.pc.id))
        blob += " ".join(t.model_dump_json() for t in calls.targets_for(duckdb_session, f.pc.id))
        for word in ('"ac"', "hp_current", "hp_max", '"hp"', "attack_die"):
            assert word not in blob

    def test_an_unseen_creature_is_not_a_target(self, duckdb_session: Session):
        f = Fight(duckdb_session, hold_second=True)
        names = [t.name for t in calls.targets_for(duckdb_session, f.pc.id)]
        assert names == ["Willa", "Wolf 1", "Thane"]
        with pytest.raises(ValueError) as unseen:
            f.swing(target=f.other)
        with pytest.raises(ValueError) as unknown:
            calls.send(
                duckdb_session,
                f.pc.id,
                TurnCallCreate(name="Longsword", target_ids=[uuid.uuid4()]),
            )
        # The same words for both: a refusal confirms nothing.
        assert str(unseen.value) == str(unknown.value)

    def test_only_the_newest_answers_stay_listed(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        for _ in range(calls.ANSWERS_KEPT + 2):
            f.rule(f.swing(amount=1).id, allow=True)
        f.swing(amount=1)
        mine = calls.list_for_player(duckdb_session, f.pc.id)
        assert [c.status for c in mine] == ["waiting"] + ["allowed"] * calls.ANSWERS_KEPT

    def test_taking_one_back(self, duckdb_session: Session):
        f = Fight(duckdb_session)
        sent = f.swing()
        with pytest.raises(LookupError):
            calls.withdraw(duckdb_session, f.friend.id, sent.id)
        calls.withdraw(duckdb_session, f.pc.id, sent.id)
        assert calls.list_for_dm(duckdb_session, f.gs.id, f.dm) == []
        assert calls.list_for_player(duckdb_session, f.pc.id) == []
        with pytest.raises(calls.CallAnsweredError):
            f.rule(sent.id, allow=True)


class TestWhatItSpends:
    """A slot is checked when the call is sent and spent when it is allowed."""

    def _caster(self, db: Session):
        f = Fight(db, cls=CharacterClass.WIZARD)
        spell = SpellRepo.create(
            db,
            SpellCreate(
                name=f"Spark {uuid.uuid4().hex[:6]}",
                level=1,
                school="Evocation",
                classes=["Wizard"],
                casting_time="Action",
                range="60 ft",
                duration="Instant",
                description="x",
            ),
        )
        row = spellcasting_service.learn_spell(
            db, f.pc.id, CharacterSpellCreate(spell_id=spell.id, known=True, prepared=True), f.dm
        )
        return f, spell, row

    def _left(self, f: Fight, level=1) -> int:
        return spellcasting_service.slot_state(f.db, f.pc.id, f.dm).levels[str(level)].remaining

    def _cast(self, f: Fight, row, **more):
        return calls.send(
            f.db,
            f.pc.id,
            TurnCallCreate(
                name="anything",
                kind="spell",
                target_ids=[f.wolf.id],
                amount=6,
                effect="damage",
                character_spell_id=row.id,
                **more,
            ),
        )

    def test_spent_on_allow_not_on_send(self, duckdb_session: Session):
        f, spell, row = self._caster(duckdb_session)
        before = self._left(f)
        sent = self._cast(f, row)
        assert sent.name == spell.name
        assert self._left(f) == before
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert "1st-level slot" in (waiting.spends or "")
        f.rule(sent.id, allow=True)
        assert self._left(f) == before - 1
        assert f.hp(f.wolf) == 4

    def test_refusing_spends_nothing(self, duckdb_session: Session):
        f, _spell, row = self._caster(duckdb_session)
        before = self._left(f)
        f.rule(self._cast(f, row).id, allow=False)
        assert self._left(f) == before

    def test_the_dm_can_allow_without_spending(self, duckdb_session: Session):
        f, _spell, row = self._caster(duckdb_session)
        before = self._left(f)
        f.rule(self._cast(f, row).id, allow=True, spend=False)
        assert self._left(f) == before
        assert f.hp(f.wolf) == 4

    def test_a_slot_gone_before_the_ruling_stops_it_whole(self, duckdb_session: Session):
        f, _spell, row = self._caster(duckdb_session)
        sent = self._cast(f, row)
        while self._left(f) > 0:
            spellcasting_service.expend_slot(duckdb_session, f.pc.id, 1, f.dm)
        with pytest.raises(NoSpellSlotError):
            f.rule(sent.id, allow=True)
        assert f.hp(f.wolf) == 10
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert waiting.status == "waiting"

    def test_no_slot_no_send(self, duckdb_session: Session):
        f, _spell, row = self._caster(duckdb_session)
        while self._left(f) > 0:
            spellcasting_service.expend_slot(duckdb_session, f.pc.id, 1, f.dm)
        with pytest.raises(NoSpellSlotError):
            self._cast(f, row)

    def test_another_characters_spell_is_not_found(self, duckdb_session: Session):
        f, _spell, row = self._caster(duckdb_session)
        with pytest.raises(LookupError):
            calls.send(
                duckdb_session,
                f.friend.id,
                TurnCallCreate(name="x", cost="reaction", character_spell_id=row.id),
            )


class TestAFeatureUse:
    """A tracked feature's use is checked when sent and spent when allowed."""

    def _second_wind(self, db: Session):
        f = Fight(db, friend_hp=10)
        feature_service.sync_for_level(db, f.pc.id, f.dm)
        row = next(
            r
            for r in feature_service.list_for_character(db, f.pc.id, f.dm)
            if r.feature_name == "Second Wind"
        )
        return f, row

    def _spent(self, f: Fight, row) -> int:
        rows = feature_service.list_for_character(f.db, f.pc.id, f.dm)
        return next(r for r in rows if r.id == row.id).uses_spent

    def _use(self, f: Fight, row, who=None):
        return calls.send(
            f.db,
            (who or f.pc).id,
            TurnCallCreate(
                name="Second Wind",
                cost="bonus",
                kind="feature",
                target_ids=[f.friend_row.id],
                amount=5,
                effect="heal",
                feature_id=row.id,
            ),
        )

    def test_spent_on_allow_not_on_send(self, duckdb_session: Session):
        f, row = self._second_wind(duckdb_session)
        sent = self._use(f, row)
        assert self._spent(f, row) == 0
        [waiting] = calls.list_for_dm(duckdb_session, f.gs.id, f.dm)
        assert "Second Wind" in (waiting.spends or "")
        f.rule(sent.id, allow=True)
        assert self._spent(f, row) == 1
        assert CharacterRepo.get_by_id(duckdb_session, f.friend.id).hp_current == 15

    def test_refusing_spends_nothing(self, duckdb_session: Session):
        f, row = self._second_wind(duckdb_session)
        f.rule(self._use(f, row).id, allow=False)
        assert self._spent(f, row) == 0

    def test_none_left_no_send(self, duckdb_session: Session):
        f, row = self._second_wind(duckdb_session)
        feature_service.set_uses_spent(duckdb_session, row.id, row.max_uses, f.dm)
        with pytest.raises(ValueError, match="not enough uses"):
            self._use(f, row)

    def test_another_characters_feature_is_refused(self, duckdb_session: Session):
        f, row = self._second_wind(duckdb_session)
        with pytest.raises(ValueError, match="isn't on this character"):
            calls.send(
                duckdb_session,
                f.friend.id,
                TurnCallCreate(name="x", cost="reaction", feature_id=row.id),
            )
