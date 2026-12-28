"""Tokens the players have not been shown yet (Plan 153).

A DM sets a table before the players arrive at it. A token can wait in one of
two places, both on the DM's screens only:

- ``held``: standing on the map, where the DM put it;
- ``tray``: not on the map yet, kept in the DM's tray until it is dropped in.

Neither is a flag the players' screens are trusted to respect. A token with a
stage is left out of everything a player's screen is sent, and so is the row it
stands for in the turn order: nothing about it crosses until the DM shows it.

This module is the one place that decides which combat rows those are, so the
table projection, the players' phones and the turn events all agree.
"""

import re
import uuid
from typing import Any, Iterable

from sqlmodel import Session as DBSession

from db.repos.session_repo import SessionCombatantRepo
from db.repos.table_state_repo import TableStateRepo

HELD = "held"
TRAY = "tray"
STAGES = (HELD, TRAY)


def stem(name: str | None) -> str:
    """A name reduced to what two spellings of the same creature share.

    ``"Cultist 1"`` and a token labelled ``"Cultist"`` both become ``cultist``;
    ``"Mira (ally, Large)"`` and ``"Mira (ally) - Large"`` both ``miraallylarge``.

    Args:
        name: A combatant name or a token label.

    Returns:
        Lower-case alphanumerics with any trailing number dropped.
    """
    flat = re.sub(r"[^a-z0-9]+", "", (name or "").lower())
    return re.sub(r"\d+$", "", flat) or flat


def staged(token: Any) -> bool:
    """Whether a stored token is waiting off the players' screens.

    Anything in the field counts, known or not: a value this code does not
    recognise keeps the token back rather than showing it.

    Args:
        token: A stored token (a plain dict).

    Returns:
        True when the token has a stage.
    """
    return isinstance(token, dict) and bool(token.get("stage"))


def left_behind(
    tokens: Iterable[Any], left_map_id: str, left_floor_ids: Iterable[str]
) -> list[dict]:
    """The tokens of a table that is leaving one map for another.

    The party and whoever walks with it go where the table goes. A monster does
    not: one the players were shown stays on the map it stood on, waiting there
    like a token that was set up ahead (``held``), so the next map opens without
    the last map's fight on it. Going back, it is on the DM's screens where it
    stood, one click from the players'.

    Args:
        tokens: The stored tokens (plain dicts).
        left_map_id: The map the table is leaving.
        left_floor_ids: Every floor of that map's board, when it has floors.

    Returns:
        New token dicts; the caller's are not changed.
    """
    floors = set(left_floor_ids)
    out: list[dict] = []
    for token in tokens:
        fresh = dict(token)
        if fresh.get("kind") == "monster" and not staged(fresh):
            fresh["stage"] = HELD
            if fresh.get("floor") not in floors:
                fresh["floor"] = left_map_id
        out.append(fresh)
    return out


def unshown_combatants(tokens: Iterable[Any], combatants: Iterable[Any]) -> set[str]:
    """The combat rows whose tokens the players have not been shown.

    A token points at its row by id. Rolling initiative gives every row a new
    id, so a token whose id no longer matches is paired by name instead, one
    token to one row, in the order the tokens are stored: three waiting tokens
    of one name keep three rows of that name back, and no more.

    Args:
        tokens: Every stored token of the session (plain dicts).
        combatants: The live SessionCombatant rows.

    Returns:
        The ids (as strings) of the rows to leave out of anything a player sees.
    """
    rows = list(combatants)
    by_id = {str(c.id): c for c in rows}
    by_stem: dict[str, list] = {}
    for c in rows:
        if not c.character_id:
            by_stem.setdefault(stem(c.name), []).append(c)
    foes = [t for t in tokens if isinstance(t, dict) and t.get("kind") != "pc"]
    taken: set[str] = set()
    unshown: set[str] = set()
    loose: list[dict] = []
    for token in foes:
        ref = token.get("ref_id")
        if ref and ref in by_id:
            taken.add(ref)
            if staged(token):
                unshown.add(ref)
        else:
            loose.append(token)
    for token in loose:
        # A shown token with no reference was never tied to a row; a waiting one is
        # paired anyway, so a row is never shown ahead of the token that stands for it.
        if not (token.get("ref_id") or staged(token)):
            continue
        free = [c for c in by_stem.get(stem(token.get("label")), []) if str(c.id) not in taken]
        if free:
            taken.add(str(free[0].id))
            if staged(token):
                unshown.add(str(free[0].id))
    return unshown


def unshown_for_session(db: DBSession, session_id: uuid.UUID) -> set[str]:
    """The combat rows of a session that no player surface may name yet.

    Args:
        db: Active database session.
        session_id: UUID of the game session.

    Returns:
        Row ids as strings; empty when nothing is waiting.
    """
    state = TableStateRepo.get_by_session(db, session_id)
    tokens = list(state.tokens or []) if state is not None else []
    if not any(staged(t) for t in tokens):
        return set()
    return unshown_combatants(tokens, SessionCombatantRepo.list_for_session(db, session_id))
