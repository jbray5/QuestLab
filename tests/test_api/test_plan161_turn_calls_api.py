"""Plan 161 — turn calls over HTTP: the phone's routes, the DM's routes, and their answers.

The service tests hold the rules; these hold the wiring: who may reach which route, and that
each refusal comes back as the right status.
"""

import uuid

import pytest
from sqlmodel import Session

from db.repos.session_repo import SessionCombatantRepo
from tests.test_api.test_combat_api import auth
from tests.test_services.test_plan161_turn_calls import Fight

# These suites address players by UUID (pre-token links); see conftest.uuid_play_links.
pytestmark = pytest.mark.usefixtures("uuid_play_links")


def _fight(engine) -> dict:
    """A running fight in the API's own database; plain ids, the session is closed."""
    with Session(engine) as s:
        f = Fight(s)
        return {
            "dm": f.dm,
            "sid": str(f.gs.id),
            "pc": str(f.pc.id),
            "friend": str(f.friend.id),
            "wolf": str(f.wolf.id),
        }


def _swing(ids: dict, **more) -> dict:
    return {
        "name": "Longsword",
        "kind": "weapon",
        "target_ids": [ids["wolf"]],
        "attack_total": 17,
        "attack_die": 12,
        "amount": 7,
        "effect": "damage",
        **more,
    }


def _wolf_hp(engine, ids: dict) -> int:
    with Session(engine) as s:
        return SessionCombatantRepo.get_by_id(s, uuid.UUID(ids["wolf"])).hp_current


def test_send_then_allow(client, api_engine):
    ids = _fight(api_engine)
    targets = client.get(f"/api/play/{ids['pc']}/calls/targets").json()
    assert [t["name"] for t in targets] == ["Willa", "Wolf 1", "Thane", "Wolf 2"]
    assert set(targets[0]) == {"id", "name", "side", "you", "out"}

    sent = client.post(f"/api/play/{ids['pc']}/calls", json=_swing(ids))
    assert sent.status_code == 201, sent.text
    assert _wolf_hp(api_engine, ids) == 10

    waiting = client.get(f"/api/sessions/{ids['sid']}/calls", headers=auth(ids["dm"])).json()
    assert [w["id"] for w in waiting] == [sent.json()["id"]]
    assert waiting[0]["targets"][0]["ac"] == 13

    ruled = client.post(
        f"/api/sessions/{ids['sid']}/calls/{sent.json()['id']}/rule",
        json={"allow": True},
        headers=auth(ids["dm"]),
    )
    assert ruled.status_code == 200, ruled.text
    assert _wolf_hp(api_engine, ids) == 3
    mine = client.get(f"/api/play/{ids['pc']}/calls").json()
    assert mine[0]["status"] == "allowed" and "hp_current" not in str(mine)

    again = client.post(
        f"/api/sessions/{ids['sid']}/calls/{sent.json()['id']}/rule",
        json={"allow": True},
        headers=auth(ids["dm"]),
    )
    assert again.status_code == 409
    assert _wolf_hp(api_engine, ids) == 3


def test_the_dm_routes_need_the_dm(client, api_engine):
    ids = _fight(api_engine)
    call = client.post(f"/api/play/{ids['pc']}/calls", json=_swing(ids)).json()
    url = f"/api/sessions/{ids['sid']}/calls"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=auth("someone@example.com")).status_code == 403
    for headers in ({}, auth("someone@example.com")):
        resp = client.post(f"{url}/{call['id']}/rule", json={"allow": True}, headers=headers)
        assert resp.status_code in (401, 403)
    assert _wolf_hp(api_engine, ids) == 10


def test_refusals_from_the_phone(client, api_engine):
    ids = _fight(api_engine)
    # Not this character's turn.
    late = client.post(f"/api/play/{ids['friend']}/calls", json=_swing(ids))
    assert late.status_code == 403
    # A target that is not in the fight.
    stray = client.post(
        f"/api/play/{ids['pc']}/calls", json=_swing(ids, target_ids=[str(uuid.uuid4())])
    )
    assert stray.status_code == 422
    # A number no die can make.
    assert (
        client.post(f"/api/play/{ids['pc']}/calls", json=_swing(ids, amount=5000)).status_code
        == 422
    )
    # A dead link.
    assert client.get(f"/api/play/{uuid.uuid4()}/calls").status_code == 404
    # Taking back someone else's call.
    call = client.post(f"/api/play/{ids['pc']}/calls", json=_swing(ids)).json()
    assert client.delete(f"/api/play/{ids['friend']}/calls/{call['id']}").status_code == 404
    assert client.delete(f"/api/play/{ids['pc']}/calls/{call['id']}").status_code == 200
    assert client.delete(f"/api/play/{ids['pc']}/calls/{call['id']}").status_code == 409
