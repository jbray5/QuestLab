"""Plan 147: a side quest's check can roll a plain ability.

What matters: the six abilities are accepted by name next to the 18 skills, and an ability rolls its
modifier alone. Proficiency in that saving throw must not creep in: this is a check, not a save.
"""

import uuid

import pytest
from pydantic import ValidationError

import services.campaign_service as camp_svc
import services.character_service as char_svc
from domain.enums import CharacterClass
from domain.homebrew import SKILLS
from domain.side_quest import (
    ABILITIES,
    QuestAdvance,
    QuestStep,
    SideQuestCreate,
    SideQuestSend,
    quest_problems,
)
from services import side_quest_service as svc


def _sorcerer(db, campaign_id, dm: str):
    """A level 5 Sorcerer: proficient in Constitution saves, with a different score per ability."""
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name="Ash",
        race="Human",
        character_class=CharacterClass.SORCERER,
        level=5,
        score_str=8,
        score_dex=12,
        score_con=14,
        score_int=10,
        score_wis=7,
        score_cha=18,
        hp_max=30,
        hp_current=30,
        ac=12,
        saving_throw_proficiencies=["CON", "CHA"],
        skill_proficiencies={"Insight": 1},
    )


def _steps(skills: list[str], dc: int = 12) -> list[dict]:
    """One check, then an ending for a pass and one for a fail."""
    return [
        {
            "id": "s1",
            "kind": "check",
            "text": "Hold on.",
            "skills": skills,
            "dc": dc,
            "pass_next": "s2",
            "fail_next": "s3",
        },
        {"id": "s2", "kind": "end", "text": "You held on."},
        {"id": "s3", "kind": "end", "text": "You didn't."},
    ]


@pytest.fixture()
def at_check(duckdb_session):
    """A sender: give it a check's skills and it returns the open run's ``(pc, quest, view)``."""
    dm = f"dm-{uuid.uuid4()}@example.com"
    camp = camp_svc.create_campaign(duckdb_session, name="Test", setting="", tone="", dm_email=dm)
    pc = _sorcerer(duckdb_session, camp.id, dm)

    def send(skills: list[str], dc: int = 12):
        """Send a one-check quest to the character and open it."""
        quest = svc.create_quest(
            duckdb_session,
            camp.id,
            SideQuestCreate(title="Hold", steps=_steps(skills, dc), start_step="s1"),
            dm,
        )
        svc.send_quest(duckdb_session, quest.id, SideQuestSend(character_ids=[pc.id]), dm)
        run = svc.list_runs(duckdb_session, quest.id, dm)[0]
        return pc, quest, svc.open_run(duckdb_session, pc.id, run.run_id)

    return send


def test_a_check_takes_abilities_and_skills_by_name():
    """Any case, each once, skills and abilities together. Anything else is refused."""
    step = QuestStep(id="s1", kind="check", skills=["constitution", "Wisdom", "CONSTITUTION"])
    assert step.skills == ["Constitution", "Wisdom"]
    assert QuestStep(id="s1", kind="check", skills=["Arcana", "Strength"]).skills == [
        "Arcana",
        "Strength",
    ]
    assert not set(ABILITIES) & set(SKILLS)
    for wrong in ("CON", "Luck", "Constitution save"):
        with pytest.raises(ValidationError, match="isn't a skill or an ability"):
            QuestStep(id="s1", kind="check", skills=[wrong])


def test_an_ability_check_can_be_sent():
    """A check that only offers abilities is finished; one that offers nothing isn't."""
    ready = [QuestStep(**s) for s in _steps(["Constitution", "Wisdom"])]
    assert quest_problems(ready, "s1") == []
    empty = [QuestStep(**s) for s in _steps([])]
    assert quest_problems(empty, "s1") == [
        "Step 1 is a check, so it needs at least one skill or ability."
    ]


@pytest.mark.parametrize(
    ("ability", "bonus"),
    [
        ("Strength", -1),
        ("Dexterity", 1),
        ("Constitution", 2),
        ("Intelligence", 0),
        ("Wisdom", -2),
        ("Charisma", 4),
    ],
)
def test_the_bonus_is_the_modifier_alone(at_check, duckdb_session, ability, bonus):
    """The phone shows it and the roll uses it. Save proficiency (Con, Cha here) adds nothing."""
    pc, _, view = at_check([ability])
    assert [(s.name, s.bonus) for s in view.step.skills] == [(ability, bonus)]
    move = QuestAdvance(step_id="s1", skill=ability, real=10)
    done = svc.advance(duckdb_session, pc.id, view.run_id, move).outcome
    assert (done.skill, done.bonus, done.total) == (ability, bonus, 10 + bonus)


@pytest.mark.parametrize(("die", "ends_on"), [(10, "s2"), (9, "s3")])
def test_meeting_the_dc_passes(at_check, duckdb_session, die, ends_on):
    """Constitution +2 against DC 12: a 10 is a pass, a 9 isn't."""
    pc, _, view = at_check(["Constitution"], dc=12)
    move = QuestAdvance(step_id="s1", skill="Constitution", real=die)
    assert svc.advance(duckdb_session, pc.id, view.run_id, move).step.id == ends_on


def test_a_skill_next_to_an_ability_keeps_its_proficiency(at_check, duckdb_session):
    """The player picks one of the two; an ability the step doesn't offer is refused."""
    pc, _, view = at_check(["Insight", "Wisdom"])
    assert [(s.name, s.bonus) for s in view.step.skills] == [("Insight", 1), ("Wisdom", -2)]
    with pytest.raises(ValueError, match="Pick one"):
        svc.advance(
            duckdb_session,
            pc.id,
            view.run_id,
            QuestAdvance(step_id="s1", skill="Charisma", real=20),
        )
