"""Plan 165 — the DM takes the party to another floor in one action.

The table follows and the characters stand at the new floor's landing with
whoever walks with them. What must hold: monsters and anything set up ahead
stay put, a fight does not stop the DM, a floor that has not been revealed is
refused, and only the campaign's own DM can do it.
"""

import uuid

import pytest

from tests.test_api.test_plan149_floor_walk import _dm, _floors, _tokens
from tests.test_api.test_plan149_turn_moves import _fight, _table, auth

pytestmark = pytest.mark.usefixtures("uuid_play_links")


def _add(client, dm: str, sid: str, *extra: dict) -> None:
    """Put more tokens on the table next to the ones already there."""
    h = auth(dm)
    tokens = client.get(f"/api/sessions/{sid}/table", headers=h).json()["tokens"]
    r = client.patch(f"/api/sessions/{sid}/table", json={"tokens": tokens + list(extra)}, headers=h)
    assert r.status_code == 200, r.text


def _token(token_id: str, kind: str, **more) -> dict:
    """A token at the middle of the map."""
    return {"id": token_id, "kind": kind, "label": token_id, "x": 500, "y": 400, "size": 1, **more}


def test_the_dm_takes_the_party_and_they_stand_at_the_landing(client, api_engine):
    """Characters and their company arrive together; the wolf and the lamp stay behind."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    _add(client, dm, sid, _token("friend", "custom"), _token("lamp", "light"))
    ground, loft, _cid = _floors(client, dm, sid, scene={"landing": [0.5, 0.5]})
    r = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=auth(dm))
    assert r.status_code == 200, r.text
    assert r.json()["active_map_id"] == loft
    shown = _tokens(client, sid)
    assert set(shown) == {"pc-a", "pc-b", "friend"}
    assert [(shown[k]["x"], shown[k]["y"]) for k in ("pc-a", "pc-b", "friend")] == [
        (250.0, 200.0),
        (300.0, 200.0),
        (350.0, 200.0),
    ]
    mine = {t["id"]: t for t in r.json()["tokens"]}
    assert mine["foe"]["floor"] == mine["lamp"]["floor"] == ground


def test_what_was_set_up_ahead_stays_where_it_waits(client, api_engine):
    """A token the players have not been shown is not carried along."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    _add(client, dm, sid, _token("waiting", "custom", stage="held", floor=ground))
    r = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=auth(dm))
    assert r.status_code == 200, r.text
    mine = {t["id"]: t for t in r.json()["tokens"]}
    assert mine["waiting"]["floor"] == ground and mine["waiting"]["stage"] == "held"
    assert "waiting" not in _tokens(client, sid)


def test_whoever_is_on_another_floor_already_is_left_there(client, api_engine):
    """Only the ones standing on the floor being left go."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid, scene={"landing": [0.5, 0.5]})
    h = auth(dm)
    tokens = client.get(f"/api/sessions/{sid}/table", headers=h).json()["tokens"]
    ahead = [dict(t, floor=loft, x=20, y=30) if t["id"] == "pc-b" else t for t in tokens]
    assert (
        client.patch(f"/api/sessions/{sid}/table", json={"tokens": ahead}, headers=h).status_code
        == 200
    )
    r = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=h)
    assert r.status_code == 200, r.text
    shown = _tokens(client, sid)
    assert (shown["pc-b"]["x"], shown["pc-b"]["y"]) == (20.0, 30.0)
    assert (shown["pc-a"]["x"], shown["pc-a"]["y"]) == (250.0, 200.0)


def test_a_fight_does_not_stop_the_dm(client, api_engine):
    """The map is the DM's to change while a fight runs."""
    dm = _dm()
    sid, a, _b = _table(client, api_engine, dm)
    _ground, loft, _cid = _floors(client, dm, sid)
    _fight(client, dm, sid, [("Ash", a), ("Wolf", None)])
    r = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=auth(dm))
    assert r.status_code == 200, r.text
    assert client.get(f"/api/table/{sid}").json()["map"]["id"] == loft


def test_going_where_the_table_already_is_changes_nothing(client, api_engine):
    """Nobody is moved by asking for the floor that is showing."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, _loft, _cid = _floors(client, dm, sid)
    before = _tokens(client, sid)
    r = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": ground}, headers=auth(dm))
    assert r.status_code == 200, r.text
    assert _tokens(client, sid) == before


def test_a_floor_not_yet_revealed_or_not_of_this_board_is_refused(client, api_engine):
    """The table does not move, and nobody is moved."""
    dm = _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid, floor_hidden=True)
    h = auth(dm)
    closed = client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=h)
    wrong = client.post(
        f"/api/sessions/{sid}/table/floor", json={"floor_id": str(uuid.uuid4())}, headers=h
    )
    assert closed.status_code == wrong.status_code == 422
    assert client.get(f"/api/table/{sid}").json()["map"]["id"] == ground


def test_only_the_tables_own_dm_can_do_it(client, api_engine):
    """Another DM is refused, and so is a caller with no identity."""
    dm, other = _dm(), _dm()
    sid, _a, _b = _table(client, api_engine, dm)
    ground, loft, _cid = _floors(client, dm, sid)
    r = client.post(
        f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}, headers=auth(other)
    )
    assert r.status_code in (403, 404)
    assert client.post(f"/api/sessions/{sid}/table/floor", json={"floor_id": loft}).status_code in (
        401,
        403,
    )
    assert client.get(f"/api/table/{sid}").json()["map"]["id"] == ground
