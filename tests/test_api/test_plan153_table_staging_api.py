"""Plan 153 — the DM's routes for waiting tokens, and the run note on a monster.

The players' link is a capability with no sign-in, so the check that matters is
on its response body: before the DM shows a token, nothing of it is there.
"""

from tests.test_api.test_plan132_monsters import _body, _h
from tests.test_api.test_table_api import _seed, auth


def _tokens() -> list[dict]:
    return [
        {"id": "a1", "kind": "monster", "label": "Wolf", "x": 10, "y": 10, "stage": "held"},
        {"id": "a2", "kind": "monster", "label": "Wolf", "x": 20, "y": 10, "stage": "held"},
        {"id": "a3", "kind": "monster", "label": "Crow", "stage": "tray"},
    ]


def _map(client, cid: str, dm: str) -> str:
    resp = client.post(
        f"/api/campaigns/{cid}/battle-maps",
        headers=auth(dm),
        json={
            "name": "Road",
            "image_url": "https://blob.example/r.jpg",
            "width": 800,
            "height": 600,
        },
    )
    assert resp.status_code in (200, 201), resp.text
    return resp.json()["id"]


def test_the_players_link_carries_nothing_until_shown(client, api_engine):
    dm = "dm_153@example.com"
    cid, sid = _seed(api_engine, dm)
    map_id = _map(client, cid, dm)
    resp = client.patch(
        f"/api/sessions/{sid}/table",
        headers=auth(dm),
        json={"active_map_id": map_id, "tokens": _tokens()},
    )
    assert resp.status_code == 200, resp.text
    before = client.get(f"/api/table/{sid}")  # no identity: the players' link
    assert before.json()["tokens"] == []
    # Ids are searched for with their quotes: two characters can turn up inside a UUID.
    for word in ("Wolf", "Crow", '"a1"', '"a3"', "held", "tray"):
        assert word not in before.text

    # Nobody but the DM shows or places.
    assert client.post(f"/api/sessions/{sid}/table/show", json={}).status_code in (401, 403)
    assert client.post(
        f"/api/sessions/{sid}/table/show", headers=auth("other@example.com"), json={}
    ).status_code in (403, 404)
    assert client.post(
        f"/api/sessions/{sid}/table/place", json={"id": "a3", "x": 1, "y": 1}
    ).status_code in (401, 403)

    shown = client.post(f"/api/sessions/{sid}/table/show", headers=auth(dm), json={})
    assert shown.status_code == 200, shown.text
    after = client.get(f"/api/table/{sid}")
    assert sorted(t["id"] for t in after.json()["tokens"]) == ["a1", "a2"]
    assert "Crow" not in after.text

    placed = client.post(
        f"/api/sessions/{sid}/table/place", headers=auth(dm), json={"id": "a3", "x": 400, "y": 300}
    )
    assert placed.status_code == 200, placed.text
    last = client.get(f"/api/table/{sid}").json()
    crow = next(t for t in last["tokens"] if t["id"] == "a3")
    assert (crow["label"], crow["x"], crow["y"]) == ("Crow", 400, 300)
    # A second drop of the same token has nothing to place.
    assert (
        client.post(
            f"/api/sessions/{sid}/table/place",
            headers=auth(dm),
            json={"id": "a3", "x": 1, "y": 1},
        ).status_code
        == 404
    )


def test_a_stage_must_be_one_of_the_two(client, api_engine):
    dm = "dm_153b@example.com"
    _cid, sid = _seed(api_engine, dm)
    resp = client.patch(
        f"/api/sessions/{sid}/table",
        headers=auth(dm),
        json={"tokens": [{"id": "x", "kind": "monster", "label": "Wolf", "stage": "out"}]},
    )
    assert resp.status_code == 422


def test_the_run_note_is_its_authors_alone(client):
    """Its author reads and writes the note; another DM gets the block without it."""
    author, other = "dm_note_a@example.com", "dm_note_b@example.com"
    made = client.post(
        "/api/monsters", headers=_h(author), json={**_body("Marsh Thing"), "run_note": "Waits."}
    )
    assert made.status_code == 201, made.text
    mid = made.json()["id"]
    assert client.get(f"/api/monsters/{mid}", headers=_h(author)).json()["run_note"] == "Waits."
    assert client.get(f"/api/monsters/{mid}", headers=_h(other)).json()["run_note"] is None
    listed = client.get("/api/monsters?search=Marsh", headers=_h(author)).json()
    assert [m["run_note"] for m in listed if m["id"] == mid] == ["Waits."]

    changed = client.patch(
        f"/api/monsters/{mid}", headers=_h(author), json={"run_note": "Moves last."}
    )
    assert changed.status_code == 200 and changed.json()["run_note"] == "Moves last."
    assert (
        client.patch(
            f"/api/monsters/{mid}", headers=_h(author), json={"run_note": "x" * 601}
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/monsters/{mid}", headers=_h(other), json={"run_note": "mine"}
        ).status_code
        == 403
    )
