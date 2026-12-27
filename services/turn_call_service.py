"""Turn calls: a player says what their character does, the DM rules on it (Plan 161).

The rule this module holds: **nothing a player sends changes the game until the DM allows it.**
Sending a call checks it (a fight is running, it is the character's turn unless it is a
reaction, every target is someone the players can see, the slot or feature it would spend is
there) and stores it. Allowing it is the only place hit points move and resources are spent,
and that is the DM's call alone: authorization is the campaign-owner check of
``session_service.get_session``.

Player-facing reads never carry a target's armour class or hit points, and never name a
combat row the players have not been shown (Plan 153).
"""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Optional

from sqlmodel import Session

from db.repos.adventure_repo import AdventureRepo
from db.repos.character_repo import CharacterRepo
from db.repos.session_repo import SessionCombatantRepo, SessionRepo
from db.repos.turn_call_repo import TurnCallRepo
from domain.session import SessionCombatantUpdate
from domain.turn_call import (
    CallOutcome,
    CallTargetRead,
    TurnCall,
    TurnCallCreate,
    TurnCallRead,
    TurnCallRuling,
    TurnCallView,
    TurnTarget,
)
from integrations.event_bus import (
    publish_session_combat_updated,
    publish_table_fx,
    publish_turn_call,
)
from services import character_service, player_service, session_service, table_stage

# A phone can have this many calls waiting on the DM at once.
WAITING_CAP = 4
# A ruled call stays on the phone this long, so the player sees the answer.
ANSWER_SHOWN = timedelta(minutes=10)
# ...and only the newest few, so a long fight does not bury the turn screen.
ANSWERS_KEPT = 3

_SIDES = {"pc": "party", "monster": "foe"}
_ORDINALS = {1: "1st", 2: "2nd", 3: "3rd"}


class CallAnsweredError(ValueError):
    """Raised when a call that was already ruled on or taken back is answered again."""


def _ordinal(n: int) -> str:
    """``2`` -> ``"2nd"``."""
    return _ORDINALS.get(n, f"{n}th")


def _pc(db: Session, pc_id: uuid.UUID):
    """The character, or LookupError (a dead link is a 404)."""
    pc = CharacterRepo.get_by_id(db, pc_id)
    if pc is None:
        raise LookupError("Character not found.")
    return pc


def _campaign_of(db: Session, game_session: Any) -> Optional[uuid.UUID]:
    """The campaign a game session belongs to."""
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
    return adventure.campaign_id if adventure is not None else None


def _fight_of(db: Session, pc: Any):
    """The running fight this character is in: ``(game session, its combat row)``.

    Raises:
        PermissionError: If no fight with this character in it is running.
    """
    found = SessionCombatantRepo.find_combatant_in_active_combat(db, pc.id)
    if found is None:
        raise PermissionError("There's no fight running for your character right now.")
    # Plan 162 — the DM can switch calls off for a session: the table rolls in the room.
    if not calls_on(found[0]):
        raise PermissionError("Your DM is taking actions at the table for this session.")
    return found


def calls_on(game_session: Any) -> bool:
    """Whether players may send calls in this session's fights (Plan 162).

    Args:
        game_session: The game session row.

    Returns:
        True unless the DM has switched calls off for the session.
    """
    return getattr(game_session, "player_calls", True) is not False


def _view(call: TurnCall) -> TurnCallView:
    """A call as its own player may see it."""
    return TurnCallView(
        id=call.id,
        cost=call.cost,
        name=call.name,
        targets=[str(t.get("name", "")) for t in (call.targets or [])],
        attack_total=call.attack_total,
        amount=call.amount,
        effect=call.effect,
        note=call.note,
        status=call.status,
        dm_note=call.dm_note,
        result=[
            CallOutcome(name=str(r.get("name", "")), amount=int(r.get("amount", 0)))
            for r in (call.result or [])
        ],
        result_effect=call.result_effect,
        changed=call.changed,
        created_at=call.created_at,
        resolved_at=call.resolved_at,
    )


# ── The player's side ─────────────────────────────────────────────────────────


def targets_for(db: Session, pc_id: uuid.UUID) -> list[TurnTarget]:
    """Who this character may aim at: everyone in its fight the players can see.

    Args:
        db: Active database session.
        pc_id: UUID of the character (the capability).

    Returns:
        The fight's rows in turn order, without any the players have not been shown. Empty
        when the character is in no running fight.

    Raises:
        LookupError: If the character does not exist.
    """
    pc = _pc(db, pc_id)
    found = SessionCombatantRepo.find_combatant_in_active_combat(db, pc.id)
    if found is None:
        return []
    game_session, _mine = found
    if not calls_on(game_session):
        return []
    unshown = table_stage.unshown_for_session(db, game_session.id)
    return [
        TurnTarget(
            id=row.id,
            name=row.name,
            side=_SIDES.get(row.type, "other"),
            you=row.character_id == pc.id,
            out=bool(row.defeated),
        )
        for row in SessionCombatantRepo.list_for_session(db, game_session.id)
        if str(row.id) not in unshown
    ]


def send(db: Session, pc_id: uuid.UUID, body: TurnCallCreate) -> TurnCallView:
    """Store a player's call for the DM to rule on. Changes nothing else.

    Args:
        db: Active database session.
        pc_id: UUID of the character (the capability).
        body: What the character does, at whom, and what was rolled.

    Returns:
        The stored call, as the player sees it.

    Raises:
        LookupError: Unknown character, or a spell that is not on its sheet.
        PermissionError: No fight is running for it, or it is not its turn (and the call is
            not a reaction).
        ValueError: Too many calls already waiting, a target that is not in the fight, a
            spell that cannot be cast that way, or a feature with no uses left.
        NoSpellSlotError: No slot of the level the call names is left.
    """
    pc = _pc(db, pc_id)
    game_session, mine = _fight_of(db, pc)
    on_turn = game_session.combat_active_combatant_id == mine.id
    if body.cost != "reaction" and not on_turn:
        raise PermissionError("It isn't your turn yet. Only a reaction can be sent now.")
    earlier = TurnCallRepo.list_for_character(db, game_session.id, pc.id)
    if sum(1 for c in earlier if c.status == "waiting") >= WAITING_CAP:
        raise ValueError("The DM still has your earlier calls. Wait for an answer first.")

    unshown = table_stage.unshown_for_session(db, game_session.id)
    rows = {row.id: row for row in SessionCombatantRepo.list_for_session(db, game_session.id)}
    targets: list[dict[str, str]] = []
    for target_id in dict.fromkeys(body.target_ids):
        row = rows.get(target_id)
        # One answer for "not in this fight" and "not shown yet": a refusal confirms nothing.
        if row is None or str(row.id) in unshown:
            raise ValueError("One of those targets isn't in the fight.")
        targets.append({"id": str(row.id), "name": row.name})

    name = body.name.strip()
    slot_level: Optional[int] = None
    if body.character_spell_id is not None:
        cast = player_service.check_cast(
            db, pc.id, body.character_spell_id, slot_level=body.slot_level, ritual=body.ritual
        )
        name, slot_level = cast["spell"], cast["slot_level"]
    if body.feature_id is not None:
        feature = player_service.own_feature(db, pc.id, body.feature_id)
        if feature.max_uses > 0 and feature.max_uses - feature.uses_spent < body.feature_amount:
            raise ValueError(f"{feature.feature_name}: not enough uses left.")

    has_amount = body.effect != "none" and body.amount is not None
    call = TurnCallRepo.save(
        db,
        TurnCall(
            session_id=game_session.id,
            character_id=pc.id,
            cost=body.cost,
            name=name[:80],
            kind=body.kind,
            detail=body.detail,
            targets=targets,
            attack_total=body.attack_total,
            attack_die=body.attack_die,
            amount=body.amount if has_amount else None,
            effect=body.effect if has_amount else "none",
            damage_type=body.damage_type,
            note=(body.note or "").strip() or None,
            character_spell_id=body.character_spell_id,
            slot_level=slot_level,
            ritual=body.ritual,
            feature_id=body.feature_id,
            feature_amount=body.feature_amount,
            off_turn=not on_turn,
        ),
    )
    publish_turn_call(pc.id, pc.campaign_id, game_session.id)
    return _view(call)


def list_for_player(db: Session, pc_id: uuid.UUID) -> list[TurnCallView]:
    """A character's calls at tonight's table: the waiting ones and the fresh answers.

    Args:
        db: Active database session.
        pc_id: UUID of the character (the capability).

    Returns:
        Newest first. Every waiting call; the newest ``ANSWERS_KEPT`` ruled ones, each for
        ``ANSWER_SHOWN``; never one the player took back.

    Raises:
        LookupError: If the character does not exist.
    """
    pc = _pc(db, pc_id)
    live = player_service.live_session(db, pc.id).get("session_id")
    if not live:
        return []
    now = datetime.now(UTC)
    out: list[TurnCallView] = []
    answers = 0
    for call in TurnCallRepo.list_for_character(db, uuid.UUID(str(live)), pc.id):
        if call.status == "withdrawn":
            continue
        if call.status != "waiting":
            at = call.resolved_at or call.created_at
            if at.tzinfo is None:
                at = at.replace(tzinfo=UTC)
            if now - at > ANSWER_SHOWN or answers >= ANSWERS_KEPT:
                continue
            answers += 1
        out.append(_view(call))
    return out


def withdraw(db: Session, pc_id: uuid.UUID, call_id: uuid.UUID) -> TurnCallView:
    """A player takes back a call the DM has not ruled on.

    Args:
        db: Active database session.
        pc_id: UUID of the character (the capability).
        call_id: UUID of the call.

    Returns:
        The call, now withdrawn.

    Raises:
        LookupError: Unknown character, or a call that is not this character's.
        CallAnsweredError: The DM already ruled on it.
    """
    pc = _pc(db, pc_id)
    call = TurnCallRepo.get_by_id(db, call_id)
    if call is None or call.character_id != pc.id:
        raise LookupError("No such call.")
    if call.status != "waiting":
        raise CallAnsweredError("The DM already answered that one.")
    call.status = "withdrawn"
    call.resolved_at = datetime.now(UTC)
    TurnCallRepo.save(db, call)
    publish_turn_call(pc.id, pc.campaign_id, call.session_id)
    return _view(call)


# ── The DM's side ─────────────────────────────────────────────────────────────


def _spends(db: Session, call: TurnCall, pc: Any) -> Optional[str]:
    """What allowing a call will spend, in words for the DM; None when nothing."""
    parts: list[str] = []
    if call.character_spell_id is not None:
        try:
            cast = player_service.check_cast(
                db, pc.id, call.character_spell_id, slot_level=call.slot_level, ritual=call.ritual
            )
        except (LookupError, ValueError) as exc:
            parts.append(str(exc))
        else:
            if call.ritual:
                parts.append("Cast as a ritual: no slot")
            elif cast["slot_level"]:
                parts.append(
                    f"Spends a {_ordinal(cast['slot_level'])}-level slot ({cast['left']} left now)"
                )
            if cast["concentration"]:
                holding = getattr(pc, "concentration_on", None)
                parts.append(
                    f"Concentration: ends {holding}"
                    if holding and holding != cast["spell"]
                    else "Starts concentration"
                )
    if call.feature_id is not None:
        try:
            feature = player_service.own_feature(db, pc.id, call.feature_id)
        except ValueError as exc:
            parts.append(str(exc))
        else:
            if feature.max_uses > 0:
                left = feature.max_uses - feature.uses_spent
                parts.append(
                    f"Spends {call.feature_amount} of {feature.feature_name} ({left} left now)"
                )
    return ". ".join(parts) or None


def _read(db: Session, call: TurnCall, rows: dict[str, Any]) -> TurnCallRead:
    """A call as the DM sees it, its targets joined to the fight as it stands."""
    pc = CharacterRepo.get_by_id(db, call.character_id)
    targets: list[CallTargetRead] = []
    for t in call.targets or []:
        row = rows.get(str(t.get("id")))
        if row is None:
            targets.append(
                CallTargetRead(
                    id=uuid.UUID(str(t["id"])), name=str(t.get("name", "")), type="", present=False
                )
            )
            continue
        ac = row.ac
        hp, hp_max = row.hp_current, row.hp_max
        if row.character_id is not None:
            sheet = CharacterRepo.get_by_id(db, row.character_id)
            if sheet is not None:
                ac = ac if ac is not None else sheet.ac
                hp, hp_max = sheet.hp_current, sheet.hp_max
        targets.append(
            CallTargetRead(
                id=row.id, name=row.name, type=row.type, ac=ac, hp_current=hp, hp_max=hp_max
            )
        )
    return TurnCallRead(
        id=call.id,
        session_id=call.session_id,
        character_id=call.character_id,
        character_name=pc.character_name if pc is not None else "Someone",
        cost=call.cost,
        name=call.name,
        kind=call.kind,
        detail=call.detail,
        targets=targets,
        attack_total=call.attack_total,
        attack_die=call.attack_die,
        amount=call.amount,
        effect=call.effect,
        damage_type=call.damage_type,
        note=call.note,
        spends=_spends(db, call, pc) if pc is not None and call.status == "waiting" else None,
        off_turn=call.off_turn,
        status=call.status,
        dm_note=call.dm_note,
        created_at=call.created_at,
    )


def list_for_dm(db: Session, session_id: uuid.UUID, dm_email: str) -> list[TurnCallRead]:
    """The calls waiting on the DM, oldest first.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        Every waiting call, with each target's armour class and hit points.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    session_service.get_session(db, session_id, dm_email)
    rows = {str(r.id): r for r in SessionCombatantRepo.list_for_session(db, session_id)}
    return [_read(db, call, rows) for call in TurnCallRepo.list_waiting(db, session_id)]


def _flavor(call: TurnCall) -> Optional[str]:
    """The kind of hit for the table's strike effect ("weapon", "fire" …), or None."""
    if call.kind in ("weapon", "unarmed", "natural"):
        return "weapon"
    kind = (call.damage_type or "").strip().lower()
    return kind if re.fullmatch(r"[a-z_]{1,24}", kind) else None


def _apply(
    db: Session,
    session_id: uuid.UUID,
    row: Any,
    effect: str,
    amount: int,
    dm_email: str,
    call: TurnCall,
) -> None:
    """Put an allowed call's damage or healing on one target."""
    if row.character_id is not None:
        # A character's hit points live on the sheet (temporary hit points first); the
        # fight's row follows it.
        if effect == "damage":
            character_service.apply_damage(db, row.character_id, amount, dm_email)
        else:
            character_service.apply_healing(db, row.character_id, amount, dm_email)
        publish_table_fx(
            session_id,
            effect,
            row.character_id,
            amount=amount,
            from_ref=call.character_id if call.character_id != row.character_id else None,
            flavor=_flavor(call) if effect == "damage" else "heal",
        )
        return
    now = row.hp_current
    after = max(0, now - amount) if effect == "damage" else min(row.hp_max, now + amount)
    session_service.update_combatant(
        db,
        session_id,
        row.id,
        dm_email,
        SessionCombatantUpdate(
            hp_current=after, hit_flavor=_flavor(call) if effect == "damage" else "heal"
        ),
    )


def rule(
    db: Session,
    session_id: uuid.UUID,
    call_id: uuid.UUID,
    dm_email: str,
    ruling: TurnCallRuling,
) -> TurnCallRead:
    """The DM allows a call (as sent or changed) or refuses it.

    Allowing spends what the call named first (so a slot that is gone stops the ruling
    before any hit point moves), then applies the damage or healing to each target.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        call_id: UUID of the call.
        dm_email: Email of the requesting DM.
        ruling: Allow or refuse, and the DM's own numbers if they differ.

    Returns:
        The call after the ruling.

    Raises:
        ValueError: The session does not exist, a target has left the fight, or the spell
            can no longer be cast that way.
        PermissionError: If the DM does not own the campaign.
        LookupError: No such call in this session.
        CallAnsweredError: It was already ruled on or taken back.
        NoSpellSlotError: Allowed with ``spend`` but the slot is gone.
    """
    game_session = session_service.get_session(db, session_id, dm_email)
    call = TurnCallRepo.get_by_id(db, call_id)
    if call is None or call.session_id != session_id:
        raise LookupError("No such call.")
    if call.status != "waiting":
        raise CallAnsweredError("That call was already answered.")
    pc = CharacterRepo.get_by_id(db, call.character_id)
    campaign_id = _campaign_of(db, game_session)
    note = (ruling.dm_note or "").strip() or None
    rows = {str(r.id): r for r in SessionCombatantRepo.list_for_session(db, session_id)}

    if not ruling.allow:
        call.status = "refused"
        call.dm_note = note
        call.resolved_at = datetime.now(UTC)
        TurnCallRepo.save(db, call)
        publish_turn_call(
            call.character_id, campaign_id, session_id, notice=f"The DM said no to {call.name}."
        )
        return _read(db, call, rows)

    effect = ruling.effect or call.effect
    sent = [(str(t["id"]), call.amount or 0) for t in (call.targets or [])]
    chosen = sent if ruling.targets is None else [(str(t.id), t.amount) for t in ruling.targets]
    if effect == "none":
        chosen = [(target_id, 0) for target_id, _ in chosen]
    for target_id, _ in chosen:
        if target_id not in rows:
            raise ValueError("A target has left the fight. Choose again, or refuse the call.")

    if ruling.spend and pc is not None:
        if call.character_spell_id is not None:
            player_service.cast_spell(
                db, pc.id, call.character_spell_id, slot_level=call.slot_level, ritual=call.ritual
            )
        if call.feature_id is not None:
            player_service.spend_feature(db, pc.id, call.feature_id, call.feature_amount)

    result: list[dict[str, Any]] = []
    for target_id, amount in chosen:
        row = rows[target_id]
        if effect != "none" and amount > 0:
            _apply(db, session_id, row, effect, amount, dm_email, call)
        result.append({"id": target_id, "name": row.name, "amount": amount})

    call.status = "allowed"
    call.dm_note = note
    call.result = result
    call.result_effect = effect
    call.changed = effect != call.effect or sorted(chosen) != sorted(sent)
    call.resolved_at = datetime.now(UTC)
    TurnCallRepo.save(db, call)
    if campaign_id is not None:
        # The DM's tracker is a store, not a query: tell it the fight's rows moved.
        publish_session_combat_updated(session_id, campaign_id)
    publish_turn_call(
        call.character_id, campaign_id, session_id, notice=f"The DM answered {call.name}."
    )
    after = {str(r.id): r for r in SessionCombatantRepo.list_for_session(db, session_id)}
    return _read(db, call, after)


def close_for_session(db: Session, session_id: uuid.UUID, note: str = "The fight ended.") -> int:
    """Refuse whatever is still waiting when a fight ends, or calls are switched off.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        note: The word each waiting player gets back.

    Returns:
        How many calls were closed.
    """
    waiting = TurnCallRepo.list_waiting(db, session_id)
    if not waiting:
        return 0
    game_session = SessionRepo.get_by_id(db, session_id)
    campaign_id = _campaign_of(db, game_session) if game_session is not None else None
    for call in waiting:
        call.status = "refused"
        call.dm_note = note
        call.resolved_at = datetime.now(UTC)
        TurnCallRepo.save(db, call)
        publish_turn_call(call.character_id, campaign_id, session_id)
    return len(waiting)
