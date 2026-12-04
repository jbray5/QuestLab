"""Plan 144: how a quest looks on the phone (campfire glow, a big line, the 3D die, a reward card).

What matters: each look reaches only the phone and step it belongs to, a reward card's picture is
never in any payload on another path, a big line has to be a real paragraph of the words that
phone gets, and every look can change after the quest is sent while the structure stays frozen.
"""

import uuid

import pytest
from pydantic import ValidationError

import services.campaign_service as camp_svc
import services.character_service as char_svc
from domain.enums import CharacterClass
from domain.side_quest import (
    QuestAdvance,
    QuestStep,
    SideQuestConflictError,
    SideQuestCreate,
    SideQuestSend,
    SideQuestUpdate,
)
from services import side_quest_service as svc

ART = "https://example.com/reward-page.webp"


def _pc(db, campaign_id, dm: str, name: str):
    """A level 1 Bard with 10 HP."""
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name=name,
        race="Human",
        character_class=CharacterClass.BARD,
        level=1,
        score_str=10,
        score_dex=10,
        score_con=10,
        score_int=10,
        score_wis=10,
        score_cha=10,
        hp_max=10,
        hp_current=10,
        ac=12,
    )


def _steps():
    """A check with the 3D die; a pass reads a big line, then the reward card; a fail ends plain."""
    return [
        {
            "id": "s1",
            "kind": "check",
            "text": "Watch her face.",
            "skills": ["Insight"],
            "dc": 14,
            "pass_next": "s2",
            "fail_next": "s4",
            "dice_3d": True,
        },
        {
            "id": "s2",
            "kind": "read",
            "text": 'A small sound.\n\n"LOUD."\n\nSomeone wakes up.',
            "shout": '"LOUD."',
            "next": "s3",
        },
        {
            "id": "s3",
            "kind": "end",
            "text": "A page.",
            "image_url": ART,
            "gp": 25,
            "reward_card": True,
        },
        {"id": "s4", "kind": "end", "text": "Nobody brings it up."},
    ]


def _setup(db, ambience="campfire"):
    """The quest, sent to Willa."""
    dm = f"dm144_{uuid.uuid4().hex[:8]}@example.com"
    campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
    willa = _pc(db, campaign.id, dm, "Willa")
    quest = svc.create_quest(
        db,
        campaign.id,
        SideQuestCreate(title="Q", steps=_steps(), ambience=ambience),
        dm,
    )
    svc.send_quest(db, quest.id, SideQuestSend(character_ids=[willa.id]), dm)
    run_id = svc.get_quest(db, quest.id, dm).runs[0].run_id
    return dm, quest, willa, run_id


def test_looks_reach_the_phone_on_their_own_steps(duckdb_session):
    """The glow is quest-wide; the die, the big line and the card each show only on their step."""
    db = duckdb_session
    _, quest, willa, run_id = _setup(db)
    assert quest.ambience == "campfire"
    assert quest.steps[0].dice_3d and quest.steps[2].reward_card

    view = svc.open_run(db, willa.id, run_id)
    assert view.ambience == "campfire"
    assert view.step.dice_3d is True and view.step.shout is None and view.step.reward_card is False

    view = svc.advance(db, willa.id, run_id, QuestAdvance(step_id="s1", skill="Insight", real=20))
    assert view.step.id == "s2"
    assert view.step.shout == '"LOUD."' and view.step.dice_3d is False

    view = svc.advance(db, willa.id, run_id, QuestAdvance(step_id="s2"))
    assert view.step.id == "s3" and view.step.reward_card is True
    assert view.step.image_url == ART and view.outcome.gp == 25


def test_the_card_picture_never_reaches_the_other_path(duckdb_session):
    """A fail ends without the card, and no payload on the way there names the picture."""
    db = duckdb_session
    _, _, willa, run_id = _setup(db)
    payloads = [svc.open_run(db, willa.id, run_id)]
    payloads.append(
        svc.advance(db, willa.id, run_id, QuestAdvance(step_id="s1", skill="Insight", real=1))
    )
    payloads.append(svc.get_view(db, willa.id, run_id))
    assert payloads[-1].step.id == "s4" and payloads[-1].step.reward_card is False
    for view in payloads:
        dumped = view.model_dump_json()
        assert ART not in dumped and "reward-page" not in dumped


def test_a_big_line_must_be_a_paragraph(duckdb_session):
    """A line that isn't one of the step's paragraphs is a problem, and can't be sent."""
    db = duckdb_session
    dm = f"dm144_{uuid.uuid4().hex[:8]}@example.com"
    campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
    steps = _steps()
    steps[1]["shout"] = "LOUD"
    quest = svc.create_quest(db, campaign.id, SideQuestCreate(title="Q", steps=steps), dm)
    assert "Step 2's big line has to match one of its paragraphs exactly." in quest.problems
    assert quest.ambience is None


def test_own_words_without_the_line_get_no_big_line(duckdb_session):
    """A character with their own words for the step only gets the line if their words have it."""
    step = QuestStep(**_steps()[1])
    assert step.shout_in(step.text) == '"LOUD."'
    assert step.shout_in("Something else entirely.") is None
    assert step.shout_in('Before.\n\n  "LOUD."  \n\nAfter.') == '"LOUD."'


def test_the_die_is_only_for_checks_and_not_for_a_no_roll(duckdb_session):
    """A read step can't have the die; a character who skips the roll doesn't get it either."""
    assert QuestStep(id="a", kind="read", text="x", dice_3d=True).dice_3d is False
    db = duckdb_session
    dm = f"dm144_{uuid.uuid4().hex[:8]}@example.com"
    campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
    willa = _pc(db, campaign.id, dm, "Willa")
    steps = _steps()
    steps[0]["no_roll"] = [str(willa.id)]
    quest = svc.create_quest(db, campaign.id, SideQuestCreate(title="Q", steps=steps), dm)
    svc.send_quest(db, quest.id, SideQuestSend(character_ids=[willa.id]), dm)
    run_id = svc.get_quest(db, quest.id, dm).runs[0].run_id
    view = svc.open_run(db, willa.id, run_id)
    assert view.step.no_roll is True and view.step.dice_3d is False


def test_looks_change_after_sending_but_structure_doesnt(duckdb_session):
    """The glow, the line, the die and the card are looks; a DC is still frozen."""
    db = duckdb_session
    dm, quest, willa, run_id = _setup(db)
    steps = [s.model_dump(mode="json") for s in quest.steps]
    steps[0]["dice_3d"] = False
    steps[1]["shout"] = None
    steps[2]["reward_card"] = False
    changed = svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps, ambience=None), dm)
    assert changed.ambience is None
    assert not changed.steps[0].dice_3d and changed.steps[1].shout is None
    assert not changed.steps[2].reward_card
    view = svc.open_run(db, willa.id, run_id)
    assert view.ambience is None and view.step.dice_3d is False

    back = svc.update_quest(db, quest.id, SideQuestUpdate(ambience="campfire"), dm)
    assert back.ambience == "campfire"

    steps[0]["dc"] = 10
    with pytest.raises(SideQuestConflictError):
        svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps), dm)


def test_only_known_looks_are_allowed():
    """An unknown ambience is refused at the boundary."""
    with pytest.raises(ValidationError):
        SideQuestCreate(title="Q", ambience="disco")
