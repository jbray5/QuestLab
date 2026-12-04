"""Plan 145: a reward a step shows but doesn't grant.

What matters: the label reaches the phone and the DM's log on its own step, nothing lands in the
bag or the purse because of it, a practice run shows it too, Play again never tries to take it
back, and it's words, so it can change after the quest is sent while gold can't. A step that
leads back to an earlier-listed step is fine as long as nothing loops.
"""

import uuid

import pytest
from pydantic import ValidationError

import services.campaign_service as camp_svc
import services.character_service as char_svc
import services.inventory_service as inv_svc
from db.repos.character_repo import CharacterRepo
from domain.enums import CharacterClass
from domain.side_quest import (
    QuestAdvance,
    QuestPlayAgain,
    QuestPractice,
    QuestStep,
    SideQuestConflictError,
    SideQuestCreate,
    SideQuestSend,
    SideQuestUpdate,
    quest_problems,
)
from services import side_quest_service as svc

LABEL = "A thing to show"


def _pc(db, campaign_id, dm: str, name: str):
    """A level 1 Paladin with 10 HP and an empty bag."""
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name=name,
        race="Human",
        character_class=CharacterClass.PALADIN,
        level=1,
        score_str=10,
        score_dex=10,
        score_con=10,
        score_int=10,
        score_wis=10,
        score_cha=10,
        hp_max=10,
        hp_current=10,
        ac=16,
    )


def _steps():
    """Go on, or wait and come back to the same choice; then take the gold or leave it."""
    return [
        {
            "id": "s1",
            "kind": "choice",
            "text": "A choice.",
            "options": [{"label": "Go", "next": "s2"}, {"label": "Wait", "next": "s5"}],
        },
        {
            "id": "s2",
            "kind": "choice",
            "text": "Another.",
            "options": [{"label": "Take", "next": "s3"}, {"label": "Leave", "next": "s4"}],
        },
        {
            "id": "s3",
            "kind": "end",
            "text": "Taken.",
            "gp": 40,
            "shown_reward": LABEL,
            "reward_card": True,
        },
        {"id": "s4", "kind": "end", "text": "Left.", "shown_reward": LABEL, "reward_card": True},
        {"id": "s5", "kind": "read", "text": "Back you go.", "next": "s2"},
    ]


def _setup(db):
    """The quest, sent to Creed and Thane (Steven isn't on it)."""
    dm = f"dm145_{uuid.uuid4().hex[:8]}@example.com"
    campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
    creed = _pc(db, campaign.id, dm, "Creed")
    thane = _pc(db, campaign.id, dm, "Thane")
    _pc(db, campaign.id, dm, "Steven")
    quest = svc.create_quest(db, campaign.id, SideQuestCreate(title="Q", steps=_steps()), dm)
    svc.send_quest(db, quest.id, SideQuestSend(character_ids=[creed.id, thane.id]), dm)
    runs = {r.character_name: r.run_id for r in svc.get_quest(db, quest.id, dm).runs}
    return dm, quest, creed, thane, runs


def _gp(db, pc_id) -> int:
    """The purse now."""
    db.expire_all()
    return CharacterRepo.get_by_id(db, pc_id).gp or 0


def test_a_jump_back_to_an_earlier_step_is_not_a_loop(duckdb_session):
    """s5 leads back to s2, listed earlier, but nothing after s2 leads to s5."""
    _, quest, *_ = _setup(duckdb_session)
    assert quest.problems == []
    looped = [QuestStep.model_validate(s) for s in _steps()]
    looped[3] = QuestStep(id="s4", kind="read", text="Round again.", next="s1")
    assert any("loops back" in p for p in quest_problems(looped, "s1"))


def test_a_shown_reward_is_listed_and_grants_nothing(duckdb_session):
    """Gold lands with it on one ending; the label is shown and logged; the bag stays empty."""
    db = duckdb_session
    dm, quest, creed, _thane, runs = _setup(db)
    before = _gp(db, creed.id)
    run_id = runs["Creed"]
    svc.open_run(db, creed.id, run_id)
    view = svc.advance(db, creed.id, run_id, QuestAdvance(step_id="s1", option=1))
    assert view.step.id == "s5" and view.outcome.shown is None
    view = svc.advance(db, creed.id, run_id, QuestAdvance(step_id="s5"))
    assert view.step.id == "s2"
    view = svc.advance(db, creed.id, run_id, QuestAdvance(step_id="s2", option=0))

    assert view.step.id == "s3" and view.status == "done" and view.step.reward_card
    assert view.outcome.gp == 40 and view.outcome.shown == LABEL and view.outcome.items == []
    assert _gp(db, creed.id) == before + 40
    assert inv_svc.list_for_character(db, creed.id, dm) == []

    # Like gold, it's logged on the move that got there.
    log = next(r for r in svc.list_runs(db, quest.id, dm) if r.character_name == "Creed").log
    assert [(e.step_id, e.gp, e.shown) for e in log if e.shown] == [("s2", 40, LABEL)]


def test_the_other_ending_shows_it_without_gold(duckdb_session):
    """Leaving the gold: the label still shows, and the purse and bag don't change."""
    db = duckdb_session
    dm, _quest, _creed, thane, runs = _setup(db)
    before = _gp(db, thane.id)
    run_id = runs["Thane"]
    svc.open_run(db, thane.id, run_id)
    svc.advance(db, thane.id, run_id, QuestAdvance(step_id="s1", option=0))
    view = svc.advance(db, thane.id, run_id, QuestAdvance(step_id="s2", option=1))
    assert view.step.id == "s4"
    assert view.outcome.gp == 0 and view.outcome.shown == LABEL and view.outcome.items == []
    assert _gp(db, thane.id) == before
    assert inv_svc.list_for_character(db, thane.id, dm) == []


def test_practice_shows_it_too(duckdb_session):
    """The DM's practice run shows the label like any other reward."""
    db = duckdb_session
    dm, quest, *_ = _setup(db)
    steven = next(
        p
        for p in char_svc.list_characters(db, quest.campaign_id, dm)
        if p.character_name == "Steven"
    )
    run = svc.practice(db, quest.id, QuestPractice(character_id=steven.id), dm)
    svc.open_run(db, steven.id, run.run_id)
    svc.advance(db, steven.id, run.run_id, QuestAdvance(step_id="s1", option=0))
    view = svc.advance(db, steven.id, run.run_id, QuestAdvance(step_id="s2", option=1))
    assert view.practice and view.outcome.shown == LABEL


def test_play_again_has_nothing_of_it_to_take_back(duckdb_session):
    """Taking back a try takes the gold; the label was never an item, so nothing is 'kept'."""
    db = duckdb_session
    dm, quest, creed, _thane, runs = _setup(db)
    before = _gp(db, creed.id)
    run_id = runs["Creed"]
    svc.open_run(db, creed.id, run_id)
    svc.advance(db, creed.id, run_id, QuestAdvance(step_id="s1", option=0))
    svc.advance(db, creed.id, run_id, QuestAdvance(step_id="s2", option=0))
    detail = svc.play_again(db, quest.id, run_id, QuestPlayAgain(take_back=True), dm)
    again = detail.log[-1]
    assert again.kind == "again" and again.taken_items == [] and again.kept_items == []
    assert _gp(db, creed.id) == before


def test_a_shown_reward_is_words(duckdb_session):
    """It can change after sending; gold can't. Trimmed, empty is none, 120 characters at most."""
    db = duckdb_session
    dm, quest, *_ = _setup(db)
    steps = [s.model_dump(mode="json") for s in quest.steps]
    steps[3]["shown_reward"] = "  Something else  "
    changed = svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps), dm)
    assert changed.steps[3].shown_reward == "Something else"

    steps[2]["gp"] = 50
    with pytest.raises(SideQuestConflictError):
        svc.update_quest(db, quest.id, SideQuestUpdate(steps=steps), dm)

    assert QuestStep(id="x", kind="end", shown_reward="   ").shown_reward is None
    with pytest.raises(ValidationError):
        QuestStep(id="x", kind="end", shown_reward="x" * 121)


def test_an_ending_with_only_a_shown_reward_is_finished():
    """No words, just the label: that's still an ending with a reward."""
    steps = [QuestStep(id="s1", kind="end", shown_reward=LABEL)]
    assert quest_problems(steps, "s1") == []
