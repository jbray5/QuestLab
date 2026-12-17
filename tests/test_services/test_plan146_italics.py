"""Plan 146: paragraphs in italics, and a shown reward that says what it does.

What matters: italics are a look, so the words stay plain and exact, a phone only hears about
paragraphs it was given (now and when rereading), a paragraph that isn't there stops a send, and
it can change after sending. A shown reward keeps its second line and still grants nothing.
"""

import uuid

import pytest

import services.campaign_service as camp_svc
import services.character_service as char_svc
import services.inventory_service as inv_svc
from domain.enums import CharacterClass
from domain.side_quest import (
    QuestAdvance,
    QuestStep,
    SideQuestConflictError,
    SideQuestCreate,
    SideQuestSend,
    SideQuestUpdate,
    quest_problems,
)
from services import side_quest_service as svc

REWARD = "A trick\nOnce a day, you may do the trick."


def _pc(db, campaign_id, dm: str, name: str):
    """A level 1 Rogue with an empty bag."""
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name=name,
        race="Human",
        character_class=CharacterClass.ROGUE,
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


def _steps(own: dict[str, str]):
    """A page with handwriting on it, then the end. ``own`` is one character's own words."""
    return [
        {
            "id": "s1",
            "kind": "read",
            "text": "A page.\n\nDear you,\n\nIt ends there.",
            "italics": ["  Dear you,  ", "", "Dear you,"],
            "text_for": own,
            "next": "s2",
        },
        {
            "id": "s2",
            "kind": "end",
            "text": "Done.\n\nA later line.",
            "italics": ["A later line."],
            "shown_reward": REWARD,
            "reward_card": True,
        },
    ]


def _setup(db):
    """The quest, sent to two characters. The second has their own words on the first step."""
    dm = f"dm146_{uuid.uuid4().hex[:8]}@example.com"
    campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
    ann = _pc(db, campaign.id, dm, "Ann")
    bo = _pc(db, campaign.id, dm, "Bo")
    steps = _steps({str(bo.id): "Nothing is written here."})
    quest = svc.create_quest(db, campaign.id, SideQuestCreate(title="Q", steps=steps), dm)
    quest = svc.update_quest(db, quest.id, SideQuestUpdate(start_step="s1"), dm)
    svc.send_quest(db, quest.id, SideQuestSend(character_ids=[ann.id, bo.id]), dm)
    runs = {r.character_name: r.run_id for r in svc.get_quest(db, quest.id, dm).runs}
    return dm, quest, ann, bo, runs


def test_the_phone_gets_the_italics_of_its_own_step_only(duckdb_session):
    """This step's, then rereading it; the words are exactly as written, and nothing is early."""
    db = duckdb_session
    _dm, _quest, ann, _bo, runs = _setup(db)
    view = svc.open_run(db, ann.id, runs["Ann"])
    assert view.step.text == "A page.\n\nDear you,\n\nIt ends there."
    assert view.step.italics == ["Dear you,"]
    assert "A later line." not in view.model_dump_json()

    view = svc.advance(db, ann.id, runs["Ann"], QuestAdvance(step_id="s1"))
    assert view.step.italics == ["A later line."]
    assert [h.italics for h in view.history] == [["Dear you,"]]


def test_a_characters_own_words_dont_leak_the_shared_line(duckdb_session):
    """Bo's phone never hears of a paragraph that isn't in Bo's words, now or when rereading."""
    db = duckdb_session
    _dm, _quest, _ann, bo, runs = _setup(db)
    view = svc.open_run(db, bo.id, runs["Bo"])
    assert view.step.text == "Nothing is written here." and view.step.italics == []
    view = svc.advance(db, bo.id, runs["Bo"], QuestAdvance(step_id="s1"))
    assert view.history[0].italics == []
    assert "Dear you," not in view.model_dump_json()


def test_italics_have_to_be_a_paragraph():
    """Part of a paragraph, or one that's gone, is something to fix before sending."""
    steps = [QuestStep(id="s1", kind="end", text="One.\n\nTwo words.", italics=["Two words."])]
    assert quest_problems(steps, "s1") == []
    steps[0] = QuestStep(id="s1", kind="end", text="One.\n\nTwo words.", italics=["Two"])
    assert any("italics" in p for p in quest_problems(steps, "s1"))


def test_italics_are_a_look(duckdb_session):
    """They can change after sending; a link still can't. A step without any has none."""
    db = duckdb_session
    dm, quest, *_ = _setup(db)
    steps = [s.model_dump(mode="json") for s in quest.steps]
    steps[0]["italics"] = ["It ends there."]
    changed = svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps), dm)
    assert changed.steps[0].italics == ["It ends there."]

    steps[0]["kind"] = "reply"
    with pytest.raises(SideQuestConflictError):
        svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps), dm)
    assert QuestStep(id="x", kind="read").italics == []


def test_a_shown_reward_keeps_its_second_line(duckdb_session):
    """The name and what it does reach the phone and the DM's log; the bag stays empty."""
    db = duckdb_session
    dm, quest, ann, _bo, runs = _setup(db)
    svc.open_run(db, ann.id, runs["Ann"])
    view = svc.advance(db, ann.id, runs["Ann"], QuestAdvance(step_id="s1"))
    assert view.outcome.shown == REWARD and view.outcome.items == []
    log = next(r for r in svc.list_runs(db, quest.id, dm) if r.character_name == "Ann").log
    assert [e.shown for e in log if e.shown] == [REWARD]
    assert inv_svc.list_for_character(db, ann.id, dm) == []
