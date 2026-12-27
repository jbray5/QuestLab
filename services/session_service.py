"""Session service — business logic and authorization for Session and Runbook operations.

Rules enforced here:
- A DM must own the parent campaign (via adventure) to manage sessions.
- session_number must be >= 1 and unique within an adventure.
- At most 20 sessions per adventure.
- A session can have at most one runbook (overwrite on regenerate).
- Status transitions are linear: Draft → Ready → InProgress → Complete.
"""

import random
import re
import uuid
from datetime import UTC, date, datetime
from typing import Any, Optional

from sqlmodel import Session as DBSession

from db.repos.adventure_repo import AdventureRepo
from db.repos.campaign_repo import CampaignRepo
from db.repos.character_repo import CharacterRepo
from db.repos.combat_beat_repo import CombatBeatRepo
from db.repos.encounter_repo import EncounterRepo
from db.repos.item_repo import ItemRepo
from db.repos.monster_repo import MonsterRepo
from db.repos.session_brief_repo import SessionBriefRepo
from db.repos.session_repo import SessionCombatantRepo, SessionRepo, SessionRunbookRepo
from db.repos.table_state_repo import TableStateRepo
from domain.enums import SessionStatus
from domain.session import Session as GameSession
from domain.session import (
    SessionCombatant,
    SessionCombatantCreate,
    SessionCombatantUpdate,
    SessionCombatStateRead,
    SessionCombatStateWrite,
    SessionCreate,
    SessionRunbook,
    SessionRunbookCreate,
    SessionRunbookUpdate,
    SessionUpdate,
)
from integrations.event_bus import (
    publish_dice_rolled,
    publish_pc_combat_updated,
    publish_pc_turn_changed,
    publish_session_combat_updated,
    publish_table_fx,
    publish_table_roll,
    publish_table_updated,
)
from services import table_stage

MAX_SESSIONS_PER_ADVENTURE = 20

# Combat lifecycle states persisted on Session.combat_state (Plan 41).
_COMBAT_STATES = {"idle", "running", "ended"}


_COMBAT_STATE_ALIASES = {
    "setup": "idle",
    "active": "running",
    "started": "running",
    "over": "ended",
}


def _normalize_combat_state(value: Optional[str]) -> str:
    """Coerce an incoming combat_state to a known value, defaulting to 'idle'.

    Plan 83 — common synonyms map to the real states instead of silently
    becoming "idle" ("active" is what every other tool calls a running fight).
    """
    v = (value or "idle").strip().lower()
    v = _COMBAT_STATE_ALIASES.get(v, v)
    return v if v in _COMBAT_STATES else "idle"


def _emit_turn_change(
    db: DBSession,
    previous_active_id: Optional[uuid.UUID],
    new_active_id: Optional[uuid.UUID],
    session_id: uuid.UUID,
    combat_round: int,
) -> None:
    """Emit pc.turn.changed events for previous + new active combatants (Plan 00028).

    If either side maps to a PC (via SessionCombatant.character_id), publish
    a turn-state change event on that PC's topic. Skipped entries (None,
    monsters/NPCs without character_id) silently no-op.

    Args:
        db: Active database session.
        previous_active_id: ID of the combatant whose turn just ended.
        new_active_id: ID of the combatant whose turn just began.
        session_id: UUID of the session.
        combat_round: Current combat round number.
    """
    # Plan 61 — the table surfaces follow turns live (glow ring + splash).
    # Without this, the projector only learns of the new turn on the next
    # unrelated table event or its slow poll.
    publish_table_updated(session_id)
    if previous_active_id and previous_active_id != new_active_id:
        prev = SessionCombatantRepo.get_by_id(db, previous_active_id)
        if prev and prev.character_id:
            publish_pc_turn_changed(prev.character_id, active=False)
    if new_active_id:
        new = SessionCombatantRepo.get_by_id(db, new_active_id)
        if new and new.character_id:
            publish_pc_turn_changed(
                new.character_id,
                active=True,
                session_id=session_id,
                round=combat_round,
                active_combatant_name=new.name,
            )
        # Plan 122 — every other player's phone learns who is up, so "Bram is up"
        # is live instead of whatever was true when the page loaded.
        if new:
            # Plan 153 — unless it is someone the players have not been shown yet.
            unseen = str(new.id) in table_stage.unshown_for_session(db, session_id)
            for other in SessionCombatantRepo.list_for_session(db, session_id):
                if other.character_id and other.character_id != new.character_id:
                    publish_pc_turn_changed(
                        other.character_id,
                        active=False,
                        session_id=session_id,
                        round=combat_round,
                        active_combatant_name=None if unseen else new.name,
                    )


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _assert_adventure_owner(db: DBSession, adventure_id: uuid.UUID, dm_email: str) -> None:
    """Verify the DM owns the campaign that contains this adventure.

    Args:
        db: Active database session.
        adventure_id: UUID of the adventure.
        dm_email: Email of the requesting DM.

    Raises:
        ValueError: If the adventure or its campaign does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    adventure = AdventureRepo.get_by_id(db, adventure_id)
    if adventure is None:
        raise ValueError(f"Adventure {adventure_id} not found.")
    campaign = CampaignRepo.get_by_id(db, adventure.campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign for adventure {adventure_id} not found.")
    if campaign.dm_email != dm_email.strip().lower():
        raise PermissionError("You do not have permission to access this adventure's sessions.")


def _require_campaign_pcs(db: DBSession, adventure_id: uuid.UUID, pc_ids) -> None:
    """Every PC id a DM puts on a session belongs to that session's campaign (SEC-005).

    Otherwise a DM could seat another table's character in their tracker or
    attendance and push turn and dice events to that player's phone.

    Args:
        db: Active database session.
        adventure_id: The session's adventure.
        pc_ids: Character ids from the request (None entries are skipped).

    Raises:
        ValueError: If any id is unknown or from another campaign.
    """
    wanted = {uuid.UUID(str(p)) for p in (pc_ids or []) if p is not None}
    if not wanted:
        return
    adventure = AdventureRepo.get_by_id(db, adventure_id)
    if adventure is None:
        raise ValueError(f"Adventure {adventure_id} not found.")
    ours = {pc.id for pc in CharacterRepo.list_by_campaign(db, adventure.campaign_id)}
    if not wanted <= ours:
        raise ValueError("A character in this request isn't in this campaign.")


def _assert_session_owner(db: DBSession, game_session: GameSession, dm_email: str) -> None:
    """Verify the DM owns the session's adventure's campaign.

    Args:
        db: Active database session.
        game_session: GameSession ORM object.
        dm_email: Email of the requesting DM.
    """
    _assert_adventure_owner(db, game_session.adventure_id, dm_email)


# ---------------------------------------------------------------------------
# Session CRUD
# ---------------------------------------------------------------------------


def list_sessions(db: DBSession, adventure_id: uuid.UUID, dm_email: str) -> list[GameSession]:
    """List all sessions in an adventure, ordered by session number.

    Args:
        db: Active database session.
        adventure_id: UUID of the parent adventure.
        dm_email: Email of the requesting DM.

    Returns:
        List of GameSession ORM objects.

    Raises:
        ValueError: If the adventure or campaign does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    _assert_adventure_owner(db, adventure_id, dm_email)
    return SessionRepo.list_by_adventure(db, adventure_id)


def get_session(db: DBSession, session_id: uuid.UUID, dm_email: str) -> GameSession:
    """Fetch a single session by ID.

    Args:
        db: Active database session.
        session_id: UUID of the session.
        dm_email: Email of the requesting DM.

    Returns:
        GameSession ORM object.

    Raises:
        ValueError: If not found.
        PermissionError: If the DM does not own the parent campaign.
    """
    game_session = SessionRepo.get_by_id(db, session_id)
    if game_session is None:
        raise ValueError(f"Session {session_id} not found.")
    _assert_session_owner(db, game_session, dm_email)
    return game_session


def create_session(
    db: DBSession,
    adventure_id: uuid.UUID,
    session_number: int,
    title: str,
    dm_email: str,
    date_planned: Optional[date] = None,
    attending_pc_ids: Optional[list[uuid.UUID]] = None,
    actual_notes: Optional[str] = None,
) -> GameSession:
    """Create a new game session.

    Args:
        db: Active database session.
        adventure_id: UUID of the parent adventure.
        session_number: Sequential session number (>= 1).
        title: Session title.
        dm_email: Email of the owning DM.
        date_planned: Optional planned date for the session.
        attending_pc_ids: UUIDs of player characters attending this session.
        actual_notes: Optional DM notes taken after the session.

    Returns:
        Newly created GameSession ORM object.

    Raises:
        ValueError: If validation fails or session limit reached.
        PermissionError: If DM does not own the campaign.
    """
    title = title.strip()
    if not title:
        raise ValueError("Session title cannot be empty.")
    if session_number < 1:
        raise ValueError("Session number must be >= 1.")

    _assert_adventure_owner(db, adventure_id, dm_email)
    _require_campaign_pcs(db, adventure_id, attending_pc_ids)

    existing = SessionRepo.list_by_adventure(db, adventure_id)
    if len(existing) >= MAX_SESSIONS_PER_ADVENTURE:
        raise ValueError(f"Adventure already has {MAX_SESSIONS_PER_ADVENTURE} sessions (maximum).")

    payload = SessionCreate(
        adventure_id=adventure_id,
        session_number=session_number,
        title=title,
        date_planned=date_planned,
        attending_pc_ids=attending_pc_ids or [],
        actual_notes=actual_notes,
    )
    return SessionRepo.create(db, payload)


def update_session(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    update: SessionUpdate,
) -> GameSession:
    """Partially update a session.

    Args:
        db: Active database session.
        session_id: UUID of the session.
        dm_email: Email of the requesting DM.
        update: Partial update payload.

    Returns:
        Updated GameSession ORM object.

    Raises:
        ValueError: If not found.
        PermissionError: If DM does not own the campaign.
    """
    game_session = SessionRepo.get_by_id(db, session_id)
    if game_session is None:
        raise ValueError(f"Session {session_id} not found.")
    _assert_session_owner(db, game_session, dm_email)
    if update.attending_pc_ids is not None:
        _require_campaign_pcs(db, game_session.adventure_id, update.attending_pc_ids)
    was_on = getattr(game_session, "player_calls", True) is not False
    updated = SessionRepo.update(db, game_session, update)
    if was_on != (updated.player_calls is not False):
        _calls_switched(db, updated)
    return updated


def _calls_switched(db: DBSession, game_session: GameSession) -> None:
    """Tell a running fight's phones that turn calls were switched on or off (Plan 162).

    Switching off also answers whatever was still waiting, so no player is left
    looking at a call nobody will rule on.

    Args:
        db: Active database session.
        game_session: The session, after the change.
    """
    from services import turn_call_service

    if game_session.player_calls is False:
        turn_call_service.close_for_session(
            db, game_session.id, note="The DM is taking actions at the table."
        )
    campaign_id = get_campaign_id_for_adventure(db, game_session.adventure_id)
    for row in SessionCombatantRepo.list_for_session(db, game_session.id):
        if row.character_id:
            publish_pc_combat_updated(row.character_id, campaign_id)


def cascade_session_children(db: DBSession, session_id: uuid.UUID) -> None:
    """Delete everything that hangs off a session except its runbook (Plan 82).

    Postgres FKs abort a bare session delete otherwise: beats reference
    combatants, so beats go first; then combatants, the table state and the
    brief. Shared by ``delete_session`` and the campaign cascade so a campaign
    with a fight in it can be deleted in one call.

    Args:
        db: Active database session.
        session_id: UUID of the session.
    """
    for beat in CombatBeatRepo.list_for_session(db, session_id):
        CombatBeatRepo.delete(db, beat)
    for combatant in SessionCombatantRepo.list_for_session(db, session_id):
        SessionCombatantRepo.delete_one(db, combatant)
    TableStateRepo.delete_for_session(db, session_id)
    brief = SessionBriefRepo.get_by_session(db, session_id)
    if brief:
        SessionBriefRepo.delete(db, brief)


def delete_session(db: DBSession, session_id: uuid.UUID, dm_email: str) -> bool:
    """Delete a session and its runbook.

    Args:
        db: Active database session.
        session_id: UUID of the session.
        dm_email: Email of the requesting DM.

    Returns:
        True if deleted.

    Raises:
        ValueError: If not found.
        PermissionError: If DM does not own the campaign.
    """
    game_session = SessionRepo.get_by_id(db, session_id)
    if game_session is None:
        raise ValueError(f"Session {session_id} not found.")
    _assert_session_owner(db, game_session, dm_email)
    cascade_session_children(db, session_id)
    runbook = SessionRunbookRepo.get_by_session(db, session_id)
    if runbook:
        SessionRunbookRepo.delete(db, runbook)
    # Plan 161 — the calls players sent in this session go with it.
    from db.repos.turn_call_repo import TurnCallRepo

    TurnCallRepo.clear_for_session(db, session_id)
    return SessionRepo.delete(db, game_session)


# ---------------------------------------------------------------------------
# Runbook CRUD
# ---------------------------------------------------------------------------


def get_runbook(db: DBSession, session_id: uuid.UUID, dm_email: str) -> Optional[SessionRunbook]:
    """Return the runbook for a session if one exists.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        SessionRunbook if found, else None.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    _ = game_session  # ownership already verified
    return SessionRunbookRepo.get_by_session(db, session_id)


def save_runbook(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    runbook_data: SessionRunbookCreate,
) -> SessionRunbook:
    """Save (or overwrite) the runbook for a session.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        runbook_data: Validated runbook creation payload.

    Returns:
        Persisted SessionRunbook ORM object.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If DM does not own the campaign.
    """
    get_session(db, session_id, dm_email)  # verify ownership
    return SessionRunbookRepo.create(db, runbook_data)


def broadcast_dice_roll(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    roll: dict,
) -> int:
    """Fan a DM table-roll out to the attending players (Plan 39).

    Ephemeral — the roll is not persisted. Looks up the session's
    attending PCs and publishes a ``dice.rolled`` event to each one's
    topic so it lands on the player phones live.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        roll: Roll payload (label, detail, total, crit, fumble, roller).

    Returns:
        Number of PCs the roll was published to.

    Raises:
        ValueError: If the session or adventure is not found.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)  # ownership check
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    if adventure is None:
        raise ValueError(f"Adventure {game_session.adventure_id} not found.")
    # Attending PCs if specified, else every PC in the campaign.
    attending = game_session.attending_pc_ids or []
    if attending:
        pc_ids = [uuid.UUID(str(pid)) for pid in attending]
    else:
        pc_ids = [pc.id for pc in CharacterRepo.list_by_campaign(db, adventure.campaign_id)]
    publish_dice_rolled(pc_ids, adventure.campaign_id, roll)
    # Plan 85 — the DM's roll lands on the projector and the remote windows too.
    # The roll arrives as a dict (the router's model_dump); reading it as an
    # object crashed here, so the TV never got the DM's rolls (persona run 3).
    label = str(roll.get("label") or "")
    detail = str(roll.get("detail") or "")
    total = int(roll.get("total") or 0)
    dice_m = re.search(r"(\d+)d(\d+)", label)
    faces = [int(x) for x in re.findall(r"-?\d+", detail.split("]")[0])] if "[" in detail else []
    mod_m = re.search(r"\]\s*([+-]\s*\d+)", detail)
    publish_table_roll(
        session_id,
        roller=str(roll.get("roller") or "DM"),
        die=f"d{dice_m.group(2)}" if dice_m else label,
        rolls=faces or [total],
        modifier=int(mod_m.group(1).replace(" ", "")) if mod_m else 0,
        total=total,
        label=None if not dice_m else label,
    )
    return len(pc_ids)


def _link_scene_encounters(
    db: DBSession, adventure_id: uuid.UUID, scenes: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Keep a scene's fight link only when it names an encounter in this arc (Plan 128).

    Prep lets the DM pick "the fight in this scene" from the arc's encounters, and
    the HUD's script loads it into the tracker. A link to an encounter that is gone,
    belongs to another arc (or another DM), or isn't a UUID is cleared rather than
    refused, so a deleted encounter never blocks editing the rest of the runbook.

    Args:
        db: Active database session.
        adventure_id: The session's arc; only its encounters may be linked.
        scenes: The scenes from the PATCH payload, in order.

    Returns:
        The scenes with each ``encounter_id`` either a valid id string or None.
    """
    allowed = {enc.id for enc in EncounterRepo.list_by_adventure(db, adventure_id)}
    cleaned: list[dict[str, Any]] = []
    for scene in scenes:
        row = dict(scene)
        if "encounter_id" in row:
            raw = row["encounter_id"]
            try:
                enc_id = uuid.UUID(str(raw)) if raw else None
            except ValueError:
                enc_id = None
            row["encounter_id"] = str(enc_id) if enc_id in allowed else None
        cleaned.append(row)
    return cleaned


def patch_runbook(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    update: SessionRunbookUpdate,
) -> SessionRunbook:
    """Apply a partial update to an existing runbook (Plan 38 inline edit).

    Lets the DM edit any runbook field — opening_scene, scenes,
    npc_dialog, encounter_flows, closing_hooks, xp_awards, loot_awards
    — without rewriting the whole runbook. Only fields set on the
    update payload are touched; the rest of the runbook is preserved.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        update: Partial update payload (any subset of runbook fields).

    Returns:
        The updated SessionRunbook.

    Raises:
        ValueError: If the session or runbook does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)  # verify ownership
    runbook = SessionRunbookRepo.get_by_session(db, session_id)
    if runbook is None:
        raise ValueError(f"No runbook saved for session {session_id}.")
    patch = update.model_dump(exclude_unset=True)
    if patch.get("scenes") is not None:
        patch["scenes"] = _link_scene_encounters(db, game_session.adventure_id, patch["scenes"])
    for key, value in patch.items():
        setattr(runbook, key, value)
    db.add(runbook)
    db.commit()
    db.refresh(runbook)
    return runbook


# ---------------------------------------------------------------------------
# Session lifecycle
# ---------------------------------------------------------------------------

_STATUS_TRANSITIONS: dict[SessionStatus, SessionStatus] = {
    SessionStatus.DRAFT: SessionStatus.READY,
    SessionStatus.READY: SessionStatus.IN_PROGRESS,
    SessionStatus.IN_PROGRESS: SessionStatus.COMPLETE,
}


def advance_status(db: DBSession, session_id: uuid.UUID, dm_email: str) -> GameSession:
    """Advance a session's status to the next state in the lifecycle.

    Lifecycle: Draft → Ready → InProgress → Complete.
    A Complete session cannot be advanced further.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        Updated GameSession with the new status.

    Raises:
        ValueError: If the session is not found or is already Complete.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    next_status = _STATUS_TRANSITIONS.get(game_session.status)
    if next_status is None:
        raise ValueError(
            f"Session is already {game_session.status.value} and cannot be advanced further."
        )
    updated = SessionRepo.update(db, game_session, SessionUpdate(status=next_status))

    # Plan 41 — a session that finishes mid-fight (the narratively common case,
    # e.g. the boss dies and the scene ends) must not leak its turn banner into
    # the NEXT session. Mark combat ended and drop the active pointer; player
    # combat/turn lookups filter on combat_state == "running".
    if next_status == SessionStatus.COMPLETE and updated.combat_state == "running":
        combatants = SessionCombatantRepo.list_for_session(db, session_id)
        pc_ids: set[uuid.UUID] = {c.character_id for c in combatants if c.character_id is not None}
        pc_ids |= {uuid.UUID(str(pid)) for pid in (updated.attending_pc_ids or [])}
        updated.combat_state = "ended"
        updated.combat_active_combatant_id = None
        db.add(updated)
        db.commit()
        db.refresh(updated)
        for pc_id in pc_ids:
            publish_pc_turn_changed(pc_id, active=False)
        adventure = AdventureRepo.get_by_id(db, updated.adventure_id)
        if adventure is not None:
            publish_session_combat_updated(session_id, adventure.campaign_id)
    return updated


# ---------------------------------------------------------------------------
# Initiative roller
# ---------------------------------------------------------------------------


def roll_initiative(combatants: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Roll initiative for a list of combatants and return them sorted highest first.

    Each input combatant dict must have:
      - ``name`` (str)
      - ``dex_score`` (int) — raw ability score (modifier = (score - 10) // 2)
      - ``hp`` (int) — current hit points
      - ``max_hp`` (int) — maximum hit points
      - ``type`` (str) — ``'pc'`` or ``'monster'``

    Adds to each returned dict:
      - ``roll`` — the d20 result (1–20)
      - ``initiative`` — roll + DEX modifier
      - ``active`` — False (caller sets True for the current turn)
      - ``defeated`` — True if hp <= 0

    Sorting: highest initiative first. Ties broken by DEX score, then randomly.

    Args:
        combatants: List of combatant info dicts.

    Returns:
        New list of combatant dicts with initiative fields added, sorted descending.

    Raises:
        ValueError: If any combatant is missing a required field.
    """
    required = {"name", "dex_score", "hp", "max_hp", "type"}
    for i, c in enumerate(combatants):
        missing = required - c.keys()
        if missing:
            raise ValueError(f"Combatant [{i}] missing fields: {missing}")

    rolled = []
    for c in combatants:
        dex_mod = (int(c["dex_score"]) - 10) // 2
        d20 = random.randint(1, 20)
        initiative = d20 + dex_mod
        rolled.append(
            {
                **c,
                "roll": d20,
                "initiative": initiative,
                "active": False,
                "defeated": int(c["hp"]) <= 0,
            }
        )

    # Sort: initiative desc, then dex_score desc, then random tiebreak
    rolled.sort(
        key=lambda x: (x["initiative"], x["dex_score"], random.random()),
        reverse=True,
    )
    return rolled


# ---------------------------------------------------------------------------
# Session notes
# ---------------------------------------------------------------------------


def update_notes(db: DBSession, session_id: uuid.UUID, dm_email: str, notes: str) -> GameSession:
    """Persist DM notes taken during or after a session.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        notes: Free-text notes to store on the session.

    Returns:
        Updated GameSession ORM object.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    return SessionRepo.update(db, game_session, SessionUpdate(actual_notes=notes or None))


# ---------------------------------------------------------------------------
# Session runner helpers — data loading for the live session UI
# ---------------------------------------------------------------------------


def get_campaign_id_for_adventure(db: DBSession, adventure_id: uuid.UUID) -> uuid.UUID:
    """Return the campaign_id for a given adventure.

    Args:
        db: Active database session.
        adventure_id: UUID of the adventure.

    Returns:
        UUID of the parent campaign.

    Raises:
        ValueError: If the adventure does not exist.
    """
    adv = AdventureRepo.get_by_id(db, adventure_id)
    if adv is None:
        raise ValueError(f"Adventure {adventure_id} not found.")
    return adv.campaign_id


def list_pcs_for_campaign(db: DBSession, campaign_id: uuid.UUID) -> list:
    """Return all player characters in a campaign.

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.

    Returns:
        List of PlayerCharacter ORM objects.
    """
    return CharacterRepo.list_by_campaign(db, campaign_id)


def list_encounters_for_adventure(db: DBSession, adventure_id: uuid.UUID) -> list:
    """Return all encounters in an adventure.

    Args:
        db: Active database session.
        adventure_id: UUID of the adventure.

    Returns:
        List of Encounter ORM objects.
    """
    return EncounterRepo.list_by_adventure(db, adventure_id)


def get_monsters_by_ids(db: DBSession, monster_ids: list[uuid.UUID]) -> dict:
    """Batch-load monster stat blocks by a list of IDs.

    Args:
        db: Active database session.
        monster_ids: UUIDs of the monsters to fetch.

    Returns:
        Dict mapping monster UUID to MonsterStatBlock (missing IDs omitted).
    """
    result = {}
    for mid in monster_ids:
        monster = MonsterRepo.get_by_id(db, mid)
        if monster:
            result[mid] = monster
    return result


# ---------------------------------------------------------------------------
# Combat persistence — live initiative tracker survives browser refresh
# ---------------------------------------------------------------------------


def load_combat_state(
    db: DBSession, session_id: uuid.UUID, dm_email: str
) -> SessionCombatStateRead:
    """Return the persisted combat state for a session.

    Includes the combatant roster (in initiative order), current round, and
    the id of the combatant whose turn it is.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        SessionCombatStateRead with combatants, round, and active combatant id.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    combatants = SessionCombatantRepo.list_for_session(db, session_id)
    return SessionCombatStateRead.model_validate(
        {
            "session_id": session_id,
            "round": game_session.combat_round,
            "combat_state": game_session.combat_state,
            "active_combatant_id": game_session.combat_active_combatant_id,
            "combatants": combatants,
        }
    )


def save_combat_state(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    payload: SessionCombatStateWrite,
) -> SessionCombatStateRead:
    """Replace the entire combat state for a session in one transaction.

    Used when fresh initiative is rolled. Existing combatants are removed.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        payload: Full combat snapshot to persist.

    Returns:
        The newly-persisted combat state.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    _require_campaign_pcs(
        db, game_session.adventure_id, [c.character_id for c in payload.combatants]
    )
    previous_active_id = game_session.combat_active_combatant_id
    state = _normalize_combat_state(payload.combat_state)
    created = SessionCombatantRepo.replace_all(db, session_id, payload.combatants)
    valid_ids = {row.id for row in created}

    # An active turn only exists while combat is running. A seeded prep roster
    # (state="idle") must NOT set an active combatant — that is exactly what
    # fired the false "it's your turn!" banner when End Combat auto-reseeded
    # the party (Plan 41).
    if state == "running":
        active_id = (
            payload.active_combatant_id if payload.active_combatant_id in valid_ids else None
        )
        if active_id is None and created:
            active_id = created[0].id
    else:
        active_id = None

    # SessionUpdate doesn't expose combat_* columns, so mutate directly.
    game_session.combat_round = payload.round
    game_session.combat_state = state
    game_session.combat_active_combatant_id = active_id
    db.add(game_session)
    db.commit()
    db.refresh(game_session)

    if state == "running":
        # Initiative just (re)rolled. The previous active id likely points at a
        # row replace_all deleted; guard the lookup and announce the new turn.
        _emit_turn_change(
            db,
            previous_active_id if previous_active_id in valid_ids else None,
            active_id,
            session_id,
            game_session.combat_round,
        )
    else:
        # Idle/ended: ensure no player phone is left showing a turn banner from
        # a prior fight or a re-seed — clear it for every PC now in the roster.
        for row in created:
            if row.character_id:
                publish_pc_turn_changed(row.character_id, active=False)

    return SessionCombatStateRead.model_validate(
        {
            "session_id": session_id,
            "round": game_session.combat_round,
            "combat_state": game_session.combat_state,
            "active_combatant_id": game_session.combat_active_combatant_id,
            "combatants": created,
        }
    )


def add_combatant(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    payload: SessionCombatantCreate,
) -> SessionCombatStateRead:
    """Add one combatant to a live tracker without disturbing the fight.

    Unlike the full-snapshot PUT (save_combat_state), this preserves every
    existing combatant row — their ids, conditions, and attached combat beats —
    plus the current round and active-turn pointer. Only the roster's
    sort_index is recomputed so the newcomer lands in initiative order. Used
    for a late-arriving PC or a mid-fight reinforcement (Plan 41).

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        payload: New combatant to append.

    Returns:
        The full combat state after the add.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    _require_campaign_pcs(db, game_session.adventure_id, [payload.character_id])
    SessionCombatantRepo.add_one(db, session_id, payload)
    SessionCombatantRepo.recompute_sort_indexes(db, session_id)
    # Round and active pointer are deliberately left untouched.
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    if adventure is not None:
        publish_session_combat_updated(session_id, adventure.campaign_id)
    return load_combat_state(db, session_id, dm_email)


def remove_combatant(
    db: DBSession,
    session_id: uuid.UUID,
    combatant_id: uuid.UUID,
    dm_email: str,
) -> SessionCombatStateRead:
    """Remove one combatant from a live tracker without resetting the fight.

    Preserves the round and the other combatants (and their beats). If the
    removed combatant is the one whose turn it is, the pointer first advances
    to the next living combatant so the tracker never dangles at a deleted
    row; any turn banner on the removed PC's phone is cleared (Plan 41).

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        combatant_id: UUID of the combatant to remove.
        dm_email: Email of the requesting DM.

    Returns:
        The full combat state after the removal.

    Raises:
        ValueError: If the session or combatant is not found.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    combatant = SessionCombatantRepo.get_by_id(db, combatant_id)
    if combatant is None or combatant.session_id != session_id:
        raise ValueError(f"Combatant {combatant_id} not found in session {session_id}.")

    removed_pc_id = combatant.character_id
    was_active = game_session.combat_active_combatant_id == combatant_id

    # Removing whoever's turn it is: move the pointer to the next living
    # combatant BEFORE deleting so the active id never points at a dead row.
    if was_active:
        ordered = SessionCombatantRepo.list_for_session(db, session_id)
        successors = [c for c in ordered if c.id != combatant_id and not c.defeated]
        after = [c for c in successors if c.sort_index > combatant.sort_index]
        next_active = after[0] if after else (successors[0] if successors else None)
        game_session.combat_active_combatant_id = next_active.id if next_active else None
        db.add(game_session)
        db.commit()
        if game_session.combat_state == "running":
            _emit_turn_change(
                db,
                combatant_id,
                game_session.combat_active_combatant_id,
                session_id,
                game_session.combat_round,
            )

    SessionCombatantRepo.delete_one(db, combatant)
    SessionCombatantRepo.recompute_sort_indexes(db, session_id)

    if removed_pc_id:
        publish_pc_turn_changed(removed_pc_id, active=False)
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    if adventure is not None:
        publish_session_combat_updated(session_id, adventure.campaign_id)
    return load_combat_state(db, session_id, dm_email)


def update_combatant(
    db: DBSession,
    session_id: uuid.UUID,
    combatant_id: uuid.UUID,
    dm_email: str,
    update: SessionCombatantUpdate,
) -> SessionCombatant:
    """Patch a single combatant in a session's tracker.

    Args:
        db: Active database session.
        session_id: UUID of the parent session.
        combatant_id: UUID of the combatant row.
        dm_email: Email of the requesting DM.
        update: Partial update payload.

    Returns:
        Updated SessionCombatant row.

    Raises:
        ValueError: If the session or combatant is not found, or the
            combatant does not belong to the session.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)  # ownership check
    combatant = SessionCombatantRepo.get_by_id(db, combatant_id)
    if combatant is None or combatant.session_id != session_id:
        raise ValueError(f"Combatant {combatant_id} not found in session {session_id}.")
    hp_before = combatant.hp_current
    was_defeated = combatant.defeated
    # Zero HP is down, whoever sends the patch — the turn order skips them and the
    # table greys their ring. Only ever flips TO defeated; a revive says so itself.
    if update.hp_current == 0 and update.defeated is None and not was_defeated:
        update = update.model_copy(update={"defeated": True})
    updated = SessionCombatantRepo.update_one(db, combatant, update)

    # Plan 61 — combat cinema. The board reacts: HP deltas float over the
    # token, a KO gets its beat. Deltas only — the payload never carries
    # totals. Token link = character_id (PCs) or the combatant row id.
    fx_ref = updated.character_id or updated.id
    # Plan 113 — the strike: in a running fight, whoever's turn it is dealt this.
    from_ref = None
    attacker_id = getattr(game_session, "combat_active_combatant_id", None)
    if attacker_id and attacker_id != updated.id and game_session.combat_state == "running":
        attacker = SessionCombatantRepo.get_by_id(db, attacker_id)
        if attacker is not None and attacker.session_id == session_id:
            from_ref = attacker.character_id or attacker.id
    # Plan 153 — nothing plays for a creature the players have not been shown, and
    # a hit from one comes from nowhere they can see.
    unshown = table_stage.unshown_for_session(db, session_id)
    fx_on = str(updated.id) not in unshown
    if attacker_id and str(attacker_id) in unshown:
        from_ref = None
    if fx_on and update.hp_current is not None and hp_before is not None:
        delta = update.hp_current - hp_before
        if delta < 0:
            publish_table_fx(
                session_id,
                "damage",
                fx_ref,
                amount=-delta,
                from_ref=from_ref,
                flavor=update.hit_flavor,
            )
        elif delta > 0:
            publish_table_fx(
                session_id,
                "heal",
                fx_ref,
                amount=delta,
                from_ref=from_ref,
                flavor=update.hit_flavor,
            )
    if fx_on and update.defeated is True and not was_defeated:
        publish_table_fx(session_id, "ko", fx_ref)
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    campaign_id = adventure.campaign_id if adventure is not None else None

    # Plan 41 — an initiative edit changes turn order. Reseat sort_index so the
    # server's turn walk stays in lockstep with the initiative-desc order the
    # HUD shows, and tell other HUD tabs to re-sort.
    if update.initiative_roll is not None:
        SessionCombatantRepo.recompute_sort_indexes(db, session_id)
        db.refresh(updated)
        if campaign_id is not None:
            publish_session_combat_updated(session_id, campaign_id)

    # Plan 37 — if this combatant is backed by a PC, fan out a pc.combat.updated
    # event so the player's phone refetches the conditions strip + temp HP.
    if updated.character_id and campaign_id is not None:
        publish_pc_combat_updated(updated.character_id, campaign_id)
    # Plan 82 — the projected table carries conditions, HP bars and defeat
    # state from these rows; tell every table screen to re-pull so a condition
    # set from the strip shows on the TV and the remote link, not just the HUD.
    publish_table_updated(session_id)
    return updated


def clear_combat_state(db: DBSession, session_id: uuid.UUID, dm_email: str) -> int:
    """Wipe the combatant roster and reset round state for a session.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        Number of combatant rows deleted.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    # Plan 161 — a call nobody ruled on does not outlive its fight.
    from services import turn_call_service

    turn_call_service.close_for_session(db, session_id)
    # Plan 37 — clear the turn banner for EVERY attending PC, not just the
    # PCs who happen to be in the combatant list right now. Edge case the
    # narrower version missed: a PC was added to combat, became the active
    # combatant (active=True published), was then REMOVED mid-fight by the
    # DM (no active=False published), and now they're not in the combatants
    # list at end-of-combat. Their phone is stuck with a stale active=True.
    # Belt-and-suspenders: publish active=False for the union of (current
    # combatants ∪ attending PCs).
    all_combatants = SessionCombatantRepo.list_for_session(db, session_id)
    combatant_pc_ids: set[uuid.UUID] = {
        c.character_id for c in all_combatants if c.character_id is not None
    }
    attending_pc_ids: set[uuid.UUID] = {
        uuid.UUID(str(pid)) for pid in (game_session.attending_pc_ids or [])
    }
    pc_ids_to_clear: list[uuid.UUID] = list(combatant_pc_ids | attending_pc_ids)
    count = SessionCombatantRepo.clear_for_session(db, session_id)
    game_session.combat_round = 1
    game_session.combat_active_combatant_id = None
    game_session.combat_state = "ended"
    db.add(game_session)
    db.commit()
    for pc_id in pc_ids_to_clear:
        publish_pc_turn_changed(pc_id, active=False)
    # Plan 37 — notify any other HUD tabs / observers that combat is over
    # so they re-hydrate from the now-empty server state.
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    if adventure is not None:
        publish_session_combat_updated(session_id, adventure.campaign_id)
    return count


def record_item_handout(
    db: DBSession,
    session_id: uuid.UUID,
    pc_id: uuid.UUID,
    item_id: uuid.UUID,
    dm_email: str,
) -> GameSession:
    """Log an item handed from the DM to a PC during a session.

    Appends a single timestamped line to the session's ``actual_notes``,
    format: ``[YYYY-MM-DD HH:MM] Gave <item> to <pc>``. Idempotent only by
    timestamp — clicking twice in the same minute creates two lines, which
    is intentional (DM may give two of the same item).

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        pc_id: UUID of the player character receiving the item.
        item_id: UUID of the magic item being handed out.
        dm_email: Email of the requesting DM.

    Returns:
        Updated GameSession with the appended notes line.

    Raises:
        ValueError: If the session, PC, or item is not found, or if the PC
            does not belong to the same campaign as the session.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    item = ItemRepo.get_by_id(db, item_id)
    if item is None:
        raise ValueError(f"Item {item_id} not found.")
    pc = CharacterRepo.get_by_id(db, pc_id)
    if pc is None:
        raise ValueError(f"Player character {pc_id} not found.")

    # Verify the PC belongs to the same campaign as the session.
    campaign_id = get_campaign_id_for_adventure(db, game_session.adventure_id)
    if pc.campaign_id != campaign_id:
        raise ValueError(f"Player character {pc_id} does not belong to this session's campaign.")

    stamp = datetime.now(UTC).strftime("%Y-%m-%d %H:%M")
    line = f"[{stamp}] Gave {item.name} to {pc.character_name}"
    current = game_session.actual_notes or ""
    new_notes = f"{current}\n{line}".strip() if current else line
    updated = SessionRepo.update(db, game_session, SessionUpdate(actual_notes=new_notes))

    # Plan 00019 — also create or increment the PC's inventory row. Import
    # locally to avoid an import cycle (inventory_service imports nothing from
    # session_service, but services/__init__ would otherwise re-export both).
    from services import inventory_service

    inventory_service.add_handout(db, character_id=pc_id, item_id=item_id, dm_email=dm_email)
    return updated


def advance_combat_turn(
    db: DBSession, session_id: uuid.UUID, dm_email: str
) -> SessionCombatStateRead:
    """Advance the turn pointer to the next non-defeated combatant.

    Increments ``combat_round`` when the pointer wraps back to the first
    non-defeated combatant in the initiative order.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        Updated combat state.

    Raises:
        ValueError: If the session does not exist or has no combatants.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    combatants = SessionCombatantRepo.list_for_session(db, session_id)
    if not combatants:
        raise ValueError("No combatants in tracker — roll initiative first.")

    alive = [c for c in combatants if not c.defeated]
    if not alive:
        # everyone is down — keep the state as-is; caller decides what to do
        return load_combat_state(db, session_id, dm_email)

    current_id = game_session.combat_active_combatant_id
    # Walk the FULL initiative order (not just the living), so skipping a
    # just-defeated combatant does not look like a wrap. Only a genuine wrap
    # past the last combatant advances the round (Plan 41 — fixes the round
    # jumping to 1-higher when the active combatant died or was removed).
    n = len(combatants)
    cur_pos = next((i for i, c in enumerate(combatants) if c.id == current_id), None)
    if cur_pos is None:
        # Active combatant is gone from the tracker entirely (removed): advance
        # to the first living combatant without bumping the round.
        next_combatant = alive[0]
        wrapped = False
    else:
        next_combatant = None
        wrapped = False
        for step in range(1, n + 1):
            probe = combatants[(cur_pos + step) % n]
            if not probe.defeated:
                next_combatant = probe
                wrapped = (cur_pos + step) >= n
                break
        if next_combatant is None:  # defensive — `alive` is non-empty
            next_combatant = alive[0]

    new_round = game_session.combat_round + (1 if wrapped else 0)
    previous_active_id = current_id
    game_session.combat_round = new_round
    game_session.combat_active_combatant_id = next_combatant.id
    db.add(game_session)
    db.commit()
    db.refresh(game_session)

    _emit_turn_change(db, previous_active_id, next_combatant.id, session_id, new_round)

    return load_combat_state(db, session_id, dm_email)


def rewind_combat_turn(
    db: DBSession, session_id: uuid.UUID, dm_email: str
) -> SessionCombatStateRead:
    """Step the turn pointer back to the previous non-defeated combatant (Plan 90).

    The undo for an accidental End Turn. Stepping back past the top of the
    initiative order steps the round back too; the first turn of round 1 has
    nothing before it and is refused.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        Updated combat state.

    Raises:
        ValueError: If the session has no combatants, or this is the first turn.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = get_session(db, session_id, dm_email)
    combatants = SessionCombatantRepo.list_for_session(db, session_id)
    if not combatants:
        raise ValueError("No combatants in tracker — roll initiative first.")
    alive = [c for c in combatants if not c.defeated]
    if not alive:
        return load_combat_state(db, session_id, dm_email)

    current_id = game_session.combat_active_combatant_id
    n = len(combatants)
    cur_pos = next((i for i, c in enumerate(combatants) if c.id == current_id), None)
    if cur_pos is None:
        prev_combatant = alive[-1]
        wrapped = False
    else:
        prev_combatant = None
        wrapped = False
        for step in range(1, n + 1):
            idx = cur_pos - step
            probe = combatants[idx % n]
            if not probe.defeated:
                prev_combatant = probe
                wrapped = idx < 0
                break
        if prev_combatant is None:  # defensive — `alive` is non-empty
            prev_combatant = alive[-1]

    if wrapped and game_session.combat_round <= 1:
        raise ValueError("This is the first turn of round 1 — nothing to go back to.")
    new_round = game_session.combat_round - (1 if wrapped else 0)
    previous_active_id = current_id
    game_session.combat_round = new_round
    game_session.combat_active_combatant_id = prev_combatant.id
    db.add(game_session)
    db.commit()
    db.refresh(game_session)

    _emit_turn_change(db, previous_active_id, prev_combatant.id, session_id, new_round)

    return load_combat_state(db, session_id, dm_email)
