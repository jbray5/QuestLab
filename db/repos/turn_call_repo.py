"""TurnCall repository: DB access only, no business logic (Plan 161)."""

import uuid
from typing import Optional

from sqlmodel import Session, select

from domain.turn_call import TurnCall


class TurnCallRepo:
    """CRUD for the calls players send from their phones in a fight."""

    @staticmethod
    def get_by_id(session: Session, call_id: uuid.UUID) -> Optional[TurnCall]:
        """Fetch one call by primary key.

        Args:
            session: Active database session.
            call_id: UUID of the call.

        Returns:
            The call, or None.
        """
        return session.exec(select(TurnCall).where(TurnCall.id == call_id).limit(1)).first()

    @staticmethod
    def list_waiting(session: Session, session_id: uuid.UUID) -> list[TurnCall]:
        """Every call of a game session the DM has not ruled on, oldest first.

        Args:
            session: Active database session.
            session_id: UUID of the game session.

        Returns:
            The waiting calls.
        """
        stmt = (
            select(TurnCall)
            .where(TurnCall.session_id == session_id)
            .where(TurnCall.status == "waiting")
            .order_by(TurnCall.created_at.asc())
        )
        return list(session.exec(stmt).all())

    @staticmethod
    def list_for_character(
        session: Session, session_id: uuid.UUID, character_id: uuid.UUID, limit: int = 12
    ) -> list[TurnCall]:
        """One character's calls in a game session, newest first.

        Args:
            session: Active database session.
            session_id: UUID of the game session.
            character_id: UUID of the character.
            limit: The most rows to return.

        Returns:
            The newest calls, whatever their status.
        """
        stmt = (
            select(TurnCall)
            .where(TurnCall.session_id == session_id)
            .where(TurnCall.character_id == character_id)
            .order_by(TurnCall.created_at.desc())
            .limit(limit)
        )
        return list(session.exec(stmt).all())

    @staticmethod
    def save(session: Session, call: TurnCall) -> TurnCall:
        """Insert or update a call.

        Args:
            session: Active database session.
            call: The row to persist.

        Returns:
            The refreshed row.
        """
        session.add(call)
        session.commit()
        session.refresh(call)
        return call

    @staticmethod
    def clear_for_session(session: Session, session_id: uuid.UUID) -> int:
        """Delete every call of a game session (the session itself is going).

        Args:
            session: Active database session.
            session_id: UUID of the game session.

        Returns:
            How many rows were deleted.
        """
        rows = list(session.exec(select(TurnCall).where(TurnCall.session_id == session_id)).all())
        for row in rows:
            session.delete(row)
        if rows:
            session.commit()
        return len(rows)
