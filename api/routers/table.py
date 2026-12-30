"""Table View router — DM console + player-safe projection (Plan 42).

The projection endpoint (GET /table/{session_id}) is intentionally
unauthenticated: the session UUID is a capability secret, the same trust model
as the player view. Its payload carries no stats, HP, or DM-only data.
"""

import uuid

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from api.deps import DB, CurrentUser
from domain.table_state import (
    FloorChange,
    TableProjection,
    TableStateRead,
    TableStateUpdate,
    TokenPlaced,
    TokensShown,
    TurnTokenMove,
)
from services import table_service

router = APIRouter(tags=["table"])


class PingBody(BaseModel):
    """A DM ping/FX broadcast in image-pixel coordinates (Plans 42/46)."""

    x: float
    y: float
    kind: str | None = None
    amount: int | None = None


@router.get("/sessions/{session_id}/table", response_model=TableStateRead)
def get_table(session_id: uuid.UUID, db: DB, user: CurrentUser) -> TableStateRead:
    """DM-side raw table state for the console (creates one if absent).

    Args:
        session_id: UUID of the session.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The raw TableStateRead.
    """
    try:
        return table_service.get_table_state(db, session_id, user)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.patch("/sessions/{session_id}/table", response_model=TableStateRead)
def update_table(
    session_id: uuid.UUID, body: TableStateUpdate, db: DB, user: CurrentUser
) -> TableStateRead:
    """Update the projected table surface (map, fog, tokens, darkness, title).

    Args:
        session_id: UUID of the session.
        body: Partial update payload.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The refreshed TableStateRead.
    """
    try:
        return table_service.update_table_state(db, session_id, user, body)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post("/sessions/{session_id}/table/stand-down", response_model=TableStateRead)
def stand_down_group(
    session_id: uuid.UUID, body: dict[str, str], db: DB, user: CurrentUser
) -> TableStateRead:
    """Flip a whole token group from hostile to neutral (Plan 72).

    Args:
        session_id: UUID of the session.
        body: ``{"group": "<tag>"}``.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The refreshed TableStateRead.
    """
    group = (body or {}).get("group", "").strip()
    if not group:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="group required"
        )
    try:
        return table_service.stand_down(db, session_id, user, group)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post("/sessions/{session_id}/table/show", response_model=TableStateRead)
def show_waiting_tokens(
    session_id: uuid.UUID, body: TokensShown, db: DB, user: CurrentUser
) -> TableStateRead:
    """Show the players tokens that were waiting on the map (Plan 153).

    Args:
        session_id: UUID of the session.
        body: Which ones; empty for every token waiting on the map that is showing.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The refreshed TableStateRead.
    """
    try:
        return table_service.show_tokens(db, session_id, user, ids=body.ids, group=body.group)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post("/sessions/{session_id}/table/floor", response_model=TableStateRead)
def take_party_to_floor(
    session_id: uuid.UUID, body: FloorChange, db: DB, user: CurrentUser
) -> TableStateRead:
    """The DM takes the party to another floor of the board that is showing.

    Args:
        session_id: UUID of the session.
        body: The floor to go to.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The refreshed TableStateRead.
    """
    try:
        return table_service.take_party_to_floor(db, session_id, user, body.floor_id)
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/sessions/{session_id}/table/place", response_model=TableStateRead)
def place_tray_token(
    session_id: uuid.UUID, body: TokenPlaced, db: DB, user: CurrentUser
) -> TableStateRead:
    """Drop a token from the DM's tray onto the map that is showing (Plan 153).

    Args:
        session_id: UUID of the session.
        body: The token and where it lands.
        db: Database session.
        user: Authenticated DM email.

    Returns:
        The refreshed TableStateRead.
    """
    try:
        return table_service.place_token(
            db, session_id, user, body.id, body.x, body.y, keep_back=body.keep_back
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post("/sessions/{session_id}/table/ping", status_code=status.HTTP_204_NO_CONTENT)
def ping_table(session_id: uuid.UUID, body: PingBody, db: DB, user: CurrentUser) -> None:
    """Broadcast a transient "look here" ping to the Table View.

    Args:
        session_id: UUID of the session.
        body: Ping coordinates.
        db: Database session.
        user: Authenticated DM email.
    """
    try:
        table_service.ping(db, session_id, user, body.x, body.y, kind=body.kind, amount=body.amount)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.get("/table/{session_id}", response_model=TableProjection)
def get_table_projection(session_id: uuid.UUID, db: DB) -> TableProjection:
    """Player-safe projection for the projector — capability URL, no auth.

    Args:
        session_id: UUID of the session (the capability secret).
        db: Database session.

    Returns:
        The TableProjection (empty-but-valid if no state exists yet); 404 when
        the session is gone (Plan 85).
    """
    try:
        return table_service.get_projection(db, session_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/table/{session_id}/move")
def move_on_turn(session_id: uuid.UUID, body: TurnTokenMove, db: DB) -> dict:
    """Move whoever's turn it is, from the shared table screen (Plan 149).

    Capability URL, no auth — and so as narrow as it can be: only the
    character whose turn it is, only while a fight is running.

    Args:
        session_id: UUID of the session (the capability secret).
        body: The new position in image pixels.
        db: Database session.

    Returns:
        ``{"id", "x", "y"}`` of the moved token.
    """
    try:
        return table_service.move_acting_token(db, session_id, body.x, body.y)
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/table/{session_id}/floor")
def go_to_floor(session_id: uuid.UUID, body: FloorChange, db: DB) -> dict:
    """Take the party to another floor, from the shared table screen (Plan 149).

    Capability URL, no auth. It reaches only floors the DM has not hidden, on
    the board that is showing, and only between fights.

    Args:
        session_id: UUID of the session (the capability secret).
        body: The floor to go to.
        db: Database session.

    Returns:
        ``{"floor_id", "moved"}``.
    """
    try:
        return table_service.party_to_floor(db, session_id, body.floor_id)
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))
