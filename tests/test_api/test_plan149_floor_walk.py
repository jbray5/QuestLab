"""Plan 149 — the party walks to another floor of the board that is showing.

Any player may lead the way from their own link, and so may the shared table
screen. The whole table follows. What must hold: a hidden floor is never
listed and never reachable, a fight freezes the map, and nobody reaches a
floor of some other board.
"""

import json
import uuid

import pytest

from tests.test_api.test_plan149_turn_moves import _fight, _table, auth

pytestmark = pytest.mark.usefixtures("uuid_play_links")


def _dm() -> str:
    """A fresh DM email."""
    return f"dm_{uuid.uuid4().hex[:8]}@example.com"


def _floors(client, dm: str, sid: str, **loft) -> tuple[str, str, str]:
    """Give the table's map two more floors; return (ground id, loft id, campaign id)."""
    h = auth(dm)
    ground = client.get(f"/api/table/{sid}").json()["map"]
    cid = client.get("/api/campaigns", headers=h).json()[0]["id"]
    r = client.patch(f"/api/battle-maps/{ground['id']}", json={"floor_name": "Ground"}, headers=h)
    assert r.status_code == 200, r.text
    body = {
        "name": "Loft",
        "image_url": "https://example.com/loft.png",
        "width": 600,
        "height": 400,
        "grid_size": 50,
        "board_id": ground["id"],
        "floor_name": "Loft",
        **loft,
    }
    made = client.post(f"/api/campaigns/{cid}/battle-maps", json=body, headers=h)
    assert made.status_code in (200, 201), made.text
    return ground["id"], made.json()["id"], cid


def _tokens(client, sid: str) -> dict:
    """The tokens the players' screens are shown, by id."""
    return {t["id"]: t for t in client.get(f"/api/table/{sid}").json()["tokens"]}


def test_the_projection_lists_the_floors_the_party_can_reach(client, api_engine):
    """Both floors are listed by name, the one showing included."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    floors = client.get(f"/api/table/{sid}").json()["map"]["floors"]
    assert [(f["id"], f["name"]) for f in floors] == [(ground, "Ground"), (loft, "Loft")]


def test_a_map_without_floors_lists_none(client, api_engine):
    """An ordinary map has nowhere to walk to."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    assert client.get(f"/api/table/{sid}").json()["map"]["floors"] == []


def test_a_player_leads_the_party_to_another_floor(client, api_engine):
    """The map changes for everyone, the characters arrive together, the wolf stays behind."""
    dm = _dm()
    sid, a, _b = _table(client, api_engine, dm)
    _ground, loft, _cid = _floors(client, dm, sid, scene={"landing": [0.5, 0.5]})
    r = client.post(f"/api/play/{a}/table/floor", json={"session_id": sid, "floor_id": loft})
    assert r.status_code == 200, r.text
    assert r.json() == {"floor_id": loft, "moved": 2}
    assert client.get(f"/api/table/{sid}").json()["map"]["id"] == loft
    shown = _tokens(client, sid)
    assert set(shown) == {"pc-a", "pc-b"}
    # Round the landing, a square apart, inside the picture.
    assert (shown["pc-a"]["x"], shown["pc-a"]["y"]) == (250.0, 200.0)
    assert (shown["pc-b"]["x"], shown["pc-b"]["y"]) == (300.0, 200.0)


def test_going_back_finds_whoever_stayed(client, api_engine):
    """The wolf is still on the ground floor when the party comes back down."""
    dm = _dm()
    sid, a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    assert client.post(f"/api/table/{sid}/floor", json={"floor_id": loft}).status_code == 200
    assert "foe" not in _tokens(client, sid)
    back = client.post(f"/api/play/{a}/table/floor", json={"session_id": sid, "floor_id": ground})
    assert back.status_code == 200, back.text
    assert set(_tokens(client, sid)) == {"pc-a", "pc-b", "foe"}


def test_the_shared_screen_can_lead_the_way(client, api_engine):
    """The table link reaches a floor that is not hidden; going where you are is a no-op."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    assert client.post(f"/api/table/{sid}/floor", json={"floor_id": ground}).json()["moved"] == 0
    r = client.post(f"/api/table/{sid}/floor", json={"floor_id": loft})
    assert r.status_code == 200 and r.json()["moved"] == 2


def test_a_hidden_floor_is_not_listed_and_not_reachable(client, api_engine):
    """Nothing sent to players names it; asking for it by id is refused like any wrong id."""
    dm = _dm()
    sid, a, _b = _table(client, api_engine, dm)
    _ground, loft, _cid = _floors(client, dm, sid, floor_hidden=True, name="Vault")
    seen = json.dumps(client.get(f"/api/table/{sid}").json())
    assert loft not in seen and "Vault" not in seen and "Loft" not in seen
    hidden = client.post(f"/api/play/{a}/table/floor", json={"session_id": sid, "floor_id": loft})
    wrong = client.post(f"/api/table/{sid}/floor", json={"floor_id": str(uuid.uuid4())})
    assert hidden.status_code == wrong.status_code == 422
    assert hidden.json()["detail"] == wrong.json()["detail"]
    assert client.post(f"/api/table/{sid}/floor", json={"floor_id": loft}).status_code == 422


def test_nobody_changes_floors_during_a_fight(client, api_engine):
    """A fight freezes the map for players and the shared screen alike."""
    dm = _dm()
    sid, a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    _fight(client, dm, sid, [("Ash", a), ("Wolf", None)])
    mine = client.post(f"/api/play/{a}/table/floor", json={"session_id": sid, "floor_id": loft})
    shared = client.post(f"/api/table/{sid}/floor", json={"floor_id": loft})
    assert mine.status_code == shared.status_code == 403
    assert client.get(f"/api/table/{sid}").json()["map"]["id"] == ground


def test_a_floor_of_another_board_or_table_is_out_of_reach(client, api_engine):
    """A stranger's character cannot move this table, and another board's floor is no floor here."""
    dm, other = _dm(), _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    _ground, loft, _cid = _floors(client, dm, sid)
    other_sid, stranger, _c = _table(client, api_engine, other)
    r = client.post(f"/api/play/{stranger}/table/floor", json={"session_id": sid, "floor_id": loft})
    assert r.status_code == 403
    elsewhere = client.post(f"/api/table/{other_sid}/floor", json={"floor_id": loft})
    assert elsewhere.status_code == 422
    assert (
        client.post(f"/api/table/{uuid.uuid4()}/floor", json={"floor_id": loft}).status_code == 404
    )
