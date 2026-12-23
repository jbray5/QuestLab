"""Session renewal: an admin swaps a live token for a fresh one; nobody else can."""

import time

import pytest

from integrations import session_token

_AUTH_HEADER = "X-MS-CLIENT-PRINCIPAL-NAME"
_ADMIN = "boss@example.com"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("APP_SECRET", "test-secret")
    monkeypatch.setenv("BOOTSTRAP_ADMIN_EMAILS", _ADMIN)
    monkeypatch.delenv("AUTH_MODE", raising=False)


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_admin_renews_a_live_session(client):
    old = session_token.issue(_ADMIN, ttl_seconds=3600)
    r = client.post("/api/auth/renew", headers=_bearer(old))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["email"] == _ADMIN and body["user"]["is_admin"] is True
    fresh = session_token.verify(body["token"])
    assert fresh is not None and fresh["sub"] == _ADMIN and fresh["kind"] == "session"
    # A full new term, not what was left of the old one.
    assert fresh["exp"] - int(time.time()) > 29 * 24 * 3600
    assert client.get("/api/auth/me", headers=_bearer(body["token"])).status_code == 200


def test_a_dm_who_is_not_an_admin_is_refused(client):
    token = session_token.issue("someone@example.com")
    r = client.post("/api/auth/renew", headers=_bearer(token))
    assert r.status_code == 403
    assert "token" not in r.json()


def test_an_expired_token_cannot_be_renewed(client):
    stale = session_token.issue(_ADMIN, ttl_seconds=-5)
    assert client.post("/api/auth/renew", headers=_bearer(stale)).status_code == 401


def test_no_token_or_a_forged_one_is_refused(client):
    assert client.post("/api/auth/renew").status_code == 401
    assert client.post("/api/auth/renew", headers=_bearer("not.a-token")).status_code == 401
    good = session_token.issue(_ADMIN)
    body, _sig = good.split(".", 1)
    assert client.post("/api/auth/renew", headers=_bearer(f"{body}.AAAA")).status_code == 401


def test_a_trusted_header_alone_is_not_enough(client):
    """Header mode trusts the edge for ordinary routes; renewal needs the token itself."""
    r = client.post("/api/auth/renew", headers={_AUTH_HEADER: _ADMIN})
    assert r.status_code == 401


def test_other_token_kinds_are_not_sessions(client):
    state = session_token.issue(_ADMIN, kind="state")
    assert client.post("/api/auth/renew", headers=_bearer(state)).status_code == 401
