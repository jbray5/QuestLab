"""Plan 144: a quest's looks on the real routes, from the DM's form to the phone."""

import uuid

from sqlmodel import Session

import services.campaign_service as camp_svc
import services.character_service as char_svc
from db.repos.character_repo import CharacterRepo
from domain.enums import CharacterClass

_AUTH = "X-MS-CLIENT-PRINCIPAL-NAME"


def test_looks_round_trip_and_reach_the_phone(client, api_engine):
    """The DM saves the glow and a step's looks; the phone gets them; the glow can turn off."""
    dm = f"dm144_{uuid.uuid4().hex[:8]}@example.com"
    with Session(api_engine) as db:
        campaign = camp_svc.create_campaign(db, name="C", setting="S", tone="T", dm_email=dm)
        pc = char_svc.create_character(
            db,
            campaign_id=campaign.id,
            dm_email=dm,
            player_name="P",
            character_name="Willa",
            race="Human",
            character_class=CharacterClass.DRUID,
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
        key = CharacterRepo.get_by_id(db, pc.id).play_token
        campaign_id, pc_id = str(campaign.id), str(pc.id)
    head = {_AUTH: dm}
    body = {
        "title": "Q",
        "ambience": "campfire",
        "steps": [
            {"id": "a", "kind": "read", "text": "One.\n\nTWO!", "shout": "TWO!", "next": "b"},
            {"id": "b", "kind": "end", "text": "Done.", "gp": 3, "reward_card": True},
        ],
    }
    made = client.post(f"/api/campaigns/{campaign_id}/side-quests", json=body, headers=head)
    assert made.status_code == 201, made.text
    quest = made.json()
    assert quest["ambience"] == "campfire" and quest["problems"] == []
    assert quest["steps"][0]["shout"] == "TWO!" and quest["steps"][1]["reward_card"] is True

    sent = client.post(
        f"/api/side-quests/{quest['id']}/send", json={"character_ids": [pc_id]}, headers=head
    )
    run = sent.json()["quest"]["runs"][0]["run_id"]
    play = f"/api/play/{key}/side-quests/{run}"
    opened = client.post(f"{play}/open").json()
    assert opened["ambience"] == "campfire" and opened["step"]["shout"] == "TWO!"
    end = client.post(f"{play}/advance", json={"step_id": "a"}).json()
    assert end["step"]["reward_card"] is True and end["outcome"]["gp"] == 3

    off = client.patch(f"/api/side-quests/{quest['id']}", json={"ambience": None}, headers=head)
    assert off.status_code == 200, off.text
    assert off.json()["ambience"] is None
    assert client.get(play).json()["ambience"] is None
    bad = client.patch(f"/api/side-quests/{quest['id']}", json={"ambience": "x"}, headers=head)
    assert bad.status_code == 422
