"""Turn calls router: a player says what they do, the DM rules on it (Plan 161).

Two halves, two trust models:

* ``/play/{pc_id}/calls…`` — the player's phone. The path segment is the character's play
  link (capability URL, as for the rest of ``/play``). A phone can send a call, read its own,
  and take one back. It cannot change hit points, slots or uses through any of these.
* ``/sessions/{session_id}/calls…`` — the DM. Authenticated, and the service checks the DM
  owns the campaign before anything is read or applied.
"""

import uuid

from fastapi import APIRouter, HTTPException, status

from api.deps import DB, CurrentUser, PlayPcId
from domain.character import NoSpellSlotError
from domain.turn_call import (
    TurnCallCreate,
    TurnCallRead,
    TurnCallRuling,
    TurnCallView,
    TurnTarget,
)
from services import turn_call_service
from services.turn_call_service import CallAnsweredError

router = APIRouter(tags=["turn-calls"])


def _error(exc: Exception) -> HTTPException:
    """Unknown thing → 404; not allowed → 403; already answered or no slot → 409; else 422."""
    if isinstance(exc, LookupError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    if isinstance(exc, PermissionError):
        return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    if isinstance(exc, (CallAnsweredError, NoSpellSlotError)):
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))
    if "not found" in str(exc).lower():
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))


# ── The player's phone ────────────────────────────────────────────────────────


@router.get("/play/{pc_id}/calls/targets", response_model=list[TurnTarget])
def call_targets(pc_id: PlayPcId, db: DB) -> list[TurnTarget]:
    """Who this character may aim at in its fight: only those the players can see.

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        The fight's rows in turn order; empty when there is no fight.
    """
    try:
        return turn_call_service.targets_for(db, pc_id)
    except (LookupError, ValueError) as exc:
        raise _error(exc)


@router.get("/play/{pc_id}/calls", response_model=list[TurnCallView])
def my_calls(pc_id: PlayPcId, db: DB) -> list[TurnCallView]:
    """This character's waiting calls and fresh answers, newest first.

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        The calls, without any target's armour class or hit points.
    """
    try:
        return turn_call_service.list_for_player(db, pc_id)
    except (LookupError, ValueError) as exc:
        raise _error(exc)


@router.post(
    "/play/{pc_id}/calls", response_model=TurnCallView, status_code=status.HTTP_201_CREATED
)
def send_call(pc_id: PlayPcId, body: TurnCallCreate, db: DB) -> TurnCallView:
    """Send what the character does to the DM. Nothing changes until the DM allows it.

    Args:
        pc_id: UUID of the player character (the capability).
        body: The action, its targets and what was rolled.
        db: Database session.

    Returns:
        The stored call.
    """
    try:
        return turn_call_service.send(db, pc_id, body)
    except (LookupError, PermissionError, ValueError) as exc:
        raise _error(exc)


@router.delete("/play/{pc_id}/calls/{call_id}", response_model=TurnCallView)
def withdraw_call(pc_id: PlayPcId, call_id: uuid.UUID, db: DB) -> TurnCallView:
    """Take back a call the DM has not ruled on.

    Args:
        pc_id: UUID of the player character (the capability).
        call_id: UUID of the call.
        db: Database session.

    Returns:
        The call, withdrawn.
    """
    try:
        return turn_call_service.withdraw(db, pc_id, call_id)
    except (LookupError, ValueError) as exc:
        raise _error(exc)


# ── The DM ────────────────────────────────────────────────────────────────────


@router.get("/sessions/{session_id}/calls", response_model=list[TurnCallRead])
def waiting_calls(session_id: uuid.UUID, db: DB, user: CurrentUser) -> list[TurnCallRead]:
    """The calls waiting on the DM, oldest first.

    Args:
        session_id: UUID of the session.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        Every waiting call, with its targets' armour class and hit points.
    """
    try:
        return turn_call_service.list_for_dm(db, session_id, user)
    except (LookupError, PermissionError, ValueError) as exc:
        raise _error(exc)


@router.post("/sessions/{session_id}/calls/{call_id}/rule", response_model=TurnCallRead)
def rule_on_call(
    session_id: uuid.UUID, call_id: uuid.UUID, body: TurnCallRuling, db: DB, user: CurrentUser
) -> TurnCallRead:
    """Allow a call (as sent, or with the DM's own targets and numbers) or refuse it.

    Args:
        session_id: UUID of the session.
        call_id: UUID of the call.
        body: The ruling.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The call after the ruling.
    """
    try:
        return turn_call_service.rule(db, session_id, call_id, user, body)
    except (LookupError, PermissionError, ValueError) as exc:
        raise _error(exc)
