"""Plan 149 — a player moves their own figure, on their own turn.

Between fights a player's token moves freely. While a fight is running it
moves on its own turn and no other. The shared table screen may move whoever's
turn it is, and nothing else: not a foe, not between fights, not off the map.
"""

import uuid

import pytest
from sqlmodel import Session

import services.adventure_service as adv_svc
import services.campaign_service as camp_svc
import services.character_service as char_svc
import services.session_service as sess_svc
from domain.enums import CharacterClass

# These suites address players by UUID (pre-token links); see conftest.uuid_play_links.
pytestmark = pytest.mark.usefixtures("uuid_play_links")

_AUTH_HEADER = "X-MS-CLIENT-PRINCIPAL-NAME"


def auth(email: str) -> dict:
    """Trusted identity header dict for a given DM email."""
    return {_AUTH_HEADER: email}


def _pc(s: Session, campaign_id, dm: str, name: str):
    """One character in a campaign."""
    return char_svc.create_character(
        s,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name=name,
        character_name=name,
        race="Human",
        character_class=CharacterClass.FIGHTER,
        level=3,
        score_str=16,
        score_dex=12,
        score_con=14,
        score_int=8,
        score_wis=10,
        score_cha=10,
        hp_max=28,
        hp_current=28,
        ac=16,
        speed=30,
    )


def _table(client, engine, dm: str) -> tuple[str, str, str]:
    """A table with a map and two characters' tokens on it; return (session_id, first, second)."""
    with Session(engine) as s:
        campaign = camp_svc.create_campaign(s, name="Glade", setting="G", tone="T", dm_email=dm)
        adventure = adv_svc.create_adventure(
            s,
            campaign_id=campaign.id,
            title="Arc",
            synopsis="s",
            tier="Tier1",
            act_count=3,
            dm_email=dm,
        )
        gs = sess_svc.create_session(
            s,
            adventure_id=adventure.id,
            session_number=1,
            title="S1",
            dm_email=dm,
            date_planned=None,
            attending_pc_ids=[],
        )
        first = _pc(s, campaign.id, dm, "Ash")
        second = _pc(s, campaign.id, dm, "Birch")
        cid, sid, a, b = str(campaign.id), str(gs.id), str(first.id), str(second.id)
    h = auth(dm)
    bm = client.post(
        f"/api/campaigns/{cid}/battle-maps",
        json={
            "name": "Glade",
            "image_url": "https://example.com/g.png",
            "width": 1000,
            "height": 800,
        },
        headers=h,
    ).json()
    r = client.patch(
        f"/api/sessions/{sid}/table",
        json={
            "active_map_id": bm["id"],
            "tokens": [
                {
                    "id": "pc-a",
                    "kind": "pc",
                    "ref_id": a,
                    "label": "Ash",
                    "x": 10,
                    "y": 10,
                    "size": 1,
                },
                {
                    "id": "pc-b",
                    "kind": "pc",
                    "ref_id": b,
                    "label": "Birch",
                    "x": 20,
                    "y": 20,
                    "size": 1,
                },
                {
                    "id": "foe",
                    "kind": "monster",
                    "ref_id": None,
                    "label": "Wolf",
                    "x": 90,
                    "y": 90,
                    "size": 1,
                },
            ],
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    return sid, a, b


def _fight(client, dm: str, sid: str, order: list[tuple[str, str | None]]) -> None:
    """Start a fight in this order: (name, character id or None for a foe). First acts first."""
    body = {
        "round": 1,
        "combat_state": "running",
        "combatants": [
            {
                "sort_index": i,
                "name": name,
                "dex_score": 12,
                "initiative_roll": 20 - i,
                "hp_current": 20,
                "hp_max": 20,
                "type": "pc" if pc else "monster",
                **({"character_id": pc} if pc else {}),
                "ac": 14,
            }
            for i, (name, pc) in enumerate(order)
        ],
    }
    r = client.put(f"/api/sessions/{sid}/combat", json=body, headers=auth(dm))
    assert r.status_code == 200, r.text


def _spot(client, sid: str, token_id: str) -> tuple[float, float]:
    """Where a token is, as the players' screens see it."""
    tokens = {t["id"]: t for t in client.get(f"/api/table/{sid}").json()["tokens"]}
    return tokens[token_id]["x"], tokens[token_id]["y"]


def test_between_fights_a_player_moves_freely(client, api_engine):
    """No fight, no turns: each player's own token goes where they put it."""
    sid, a, b = _table(client, api_engine, "free@example.com")
    assert (
        client.post(
            f"/api/play/{a}/table/move", json={"session_id": sid, "x": 300, "y": 200}
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/play/{b}/table/move", json={"session_id": sid, "x": 400, "y": 250}
        ).status_code
        == 200
    )
    assert _spot(client, sid, "pc-a") == (300, 200)
    assert _spot(client, sid, "pc-b") == (400, 250)


def test_in_a_fight_only_the_one_whose_turn_it_is_moves(client, api_engine):
    """On Ash's turn Ash moves and Birch waits; the turn passes and it is the other way round."""
    dm = "turns@example.com"
    sid, a, b = _table(client, api_engine, dm)
    _fight(client, dm, sid, [("Ash", a), ("Birch", b)])
    waited = client.post(f"/api/play/{b}/table/move", json={"session_id": sid, "x": 500, "y": 500})
    assert waited.status_code == 403 and "turn" in waited.json()["detail"]
    assert _spot(client, sid, "pc-b") == (20, 20)
    assert (
        client.post(
            f"/api/play/{a}/table/move", json={"session_id": sid, "x": 300, "y": 200}
        ).status_code
        == 200
    )
    assert client.post(f"/api/sessions/{sid}/combat/advance", headers=auth(dm)).status_code == 200
    assert (
        client.post(
            f"/api/play/{a}/table/move", json={"session_id": sid, "x": 1, "y": 1}
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/play/{b}/table/move", json={"session_id": sid, "x": 500, "y": 500}
        ).status_code
        == 200
    )
    assert _spot(client, sid, "pc-a") == (300, 200)
    assert _spot(client, sid, "pc-b") == (500, 500)


def test_on_a_foes_turn_no_player_moves(client, api_engine):
    """The wolf is up: neither character's token can be moved by its player."""
    dm = "foe@example.com"
    sid, a, b = _table(client, api_engine, dm)
    _fight(client, dm, sid, [("Wolf", None), ("Ash", a), ("Birch", b)])
    for pc in (a, b):
        assert (
            client.post(
                f"/api/play/{pc}/table/move", json={"session_id": sid, "x": 5, "y": 5}
            ).status_code
            == 403
        )


def test_the_fight_ends_and_everyone_moves_again(client, api_engine):
    """Once the DM ends the fight the turn rule is gone."""
    dm = "over@example.com"
    sid, a, b = _table(client, api_engine, dm)
    _fight(client, dm, sid, [("Ash", a), ("Birch", b)])
    assert (
        client.post(
            f"/api/play/{b}/table/move", json={"session_id": sid, "x": 5, "y": 5}
        ).status_code
        == 403
    )
    assert client.delete(f"/api/sessions/{sid}/combat", headers=auth(dm)).status_code == 204
    assert (
        client.post(
            f"/api/play/{b}/table/move", json={"session_id": sid, "x": 5, "y": 5}
        ).status_code
        == 200
    )


def test_the_shared_screen_moves_whoever_is_up(client, api_engine):
    """The table link moves the acting character's token, and follows the turn."""
    dm = "shared@example.com"
    sid, a, b = _table(client, api_engine, dm)
    _fight(client, dm, sid, [("Ash", a), ("Birch", b)])
    moved = client.post(f"/api/table/{sid}/move", json={"x": 640, "y": 320})
    assert moved.status_code == 200 and moved.json()["id"] == "pc-a"
    assert _spot(client, sid, "pc-a") == (640, 320)
    assert _spot(client, sid, "pc-b") == (20, 20)
    client.post(f"/api/sessions/{sid}/combat/advance", headers=auth(dm))
    assert client.post(f"/api/table/{sid}/move", json={"x": 700, "y": 100}).json()["id"] == "pc-b"
    assert _spot(client, sid, "pc-a") == (640, 320)
    assert _spot(client, sid, "foe") == (90, 90)


def test_the_shared_screen_moves_nobody_between_fights_or_on_a_foes_turn(client, api_engine):
    """No fight: 403. A foe's turn: 403. Nothing on the table changes either time."""
    dm = "narrow@example.com"
    sid, a, _b = _table(client, api_engine, dm)
    assert client.post(f"/api/table/{sid}/move", json={"x": 5, "y": 5}).status_code == 403
    _fight(client, dm, sid, [("Wolf", None), ("Ash", a)])
    assert client.post(f"/api/table/{sid}/move", json={"x": 5, "y": 5}).status_code == 403
    assert _spot(client, sid, "pc-a") == (10, 10)
    assert _spot(client, sid, "foe") == (90, 90)


def test_the_shared_screen_keeps_a_move_on_the_map(client, api_engine):
    """Past the picture's edge lands on the edge; nonsense is refused; an unknown table is a 404."""
    dm = "edge@example.com"
    sid, a, _b = _table(client, api_engine, dm)
    _fight(client, dm, sid, [("Ash", a)])
    assert client.post(f"/api/table/{sid}/move", json={"x": 4000, "y": 9000}).status_code == 200
    assert _spot(client, sid, "pc-a") == (1000, 800)
    assert client.post(f"/api/table/{sid}/move", json={"x": -1, "y": 5}).status_code == 422
    assert client.post(f"/api/table/{sid}/move", json={"x": "left", "y": 5}).status_code == 422
    assert client.post(f"/api/table/{uuid.uuid4()}/move", json={"x": 5, "y": 5}).status_code == 404


def test_a_character_with_no_token_cannot_be_moved_from_the_shared_screen(client, api_engine):
    """It is their turn but they are not on the map: 422, and nobody else moves in their place."""
    dm = "absent@example.com"
    sid, a, b = _table(client, api_engine, dm)
    h = auth(dm)
    state = client.get(f"/api/sessions/{sid}/table", headers=h).json()
    kept = [t for t in state["tokens"] if t["id"] != "pc-a"]
    assert (
        client.patch(f"/api/sessions/{sid}/table", json={"tokens": kept}, headers=h).status_code
        == 200
    )
    _fight(client, dm, sid, [("Ash", a), ("Birch", b)])
    assert client.post(f"/api/table/{sid}/move", json={"x": 5, "y": 5}).status_code == 422
    assert _spot(client, sid, "pc-b") == (20, 20)
