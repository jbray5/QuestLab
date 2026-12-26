"""Turn calls: what a player says their character does in a fight, for the DM to rule on (Plan 161).

A player picks something from their turn on the phone (an attack, a spell, Dash), names who it
is aimed at, rolls, and sends it. Nothing changes yet. The DM sees the call with the numbers
beside the target's own, and allows it (as sent, or with the numbers or targets changed) or
refuses it with a sentence. Only an allowed call touches hit points, spell slots or feature uses.

Lifecycle:
    waiting   -> sent, not ruled on
    allowed   -> the DM applied it (``changed`` says whether as sent)
    refused   -> the DM said no (``dm_note`` says why)
    withdrawn -> the player took it back before a ruling

Two read shapes: ``TurnCallRead`` for the DM (with each target's armour class and hit points)
and ``TurnCallView`` for the player's own phone (names and outcomes only).
"""

import uuid
from datetime import UTC, datetime
from typing import Literal, Optional

from pydantic import BaseModel
from pydantic import Field as PydField
from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel

Cost = Literal["action", "bonus", "reaction", "free"]
Effect = Literal["damage", "heal", "none"]
Status = Literal["waiting", "allowed", "refused", "withdrawn"]


class TurnCall(SQLModel, table=True):
    """One thing a character tries to do in a fight, and the DM's ruling on it."""

    __tablename__ = "turn_calls"
    __table_args__ = {"extend_existing": True}

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    session_id: uuid.UUID = Field(index=True)
    character_id: uuid.UUID = Field(index=True)
    # What it costs on the turn: "action" | "bonus" | "reaction" | "free".
    cost: str = Field(default="action", max_length=10)
    name: str = Field(min_length=1, max_length=80)
    # The turn kit's kind ("weapon", "spell", "heal", "feature", "basic" …); a label only.
    kind: str = Field(default="", max_length=20)
    # The option's own numbers as the phone showed them ("+5 to hit · 1d8+3 slashing").
    detail: Optional[str] = Field(default=None, max_length=160)
    # Who it is aimed at: [{"id": combat row id, "name": the name players saw}].
    targets: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    attack_total: Optional[int] = Field(default=None)
    # The d20 that was kept, before the bonus: 20 is a critical hit, 1 a miss.
    attack_die: Optional[int] = Field(default=None)
    amount: Optional[int] = Field(default=None)
    # What ``amount`` is: "damage" | "heal" | "none".
    effect: str = Field(default="none", max_length=10)
    damage_type: Optional[str] = Field(default=None, max_length=30)
    note: Optional[str] = Field(default=None, max_length=240)
    # What allowing it spends: a spell slot (and concentration) or uses of a feature.
    character_spell_id: Optional[uuid.UUID] = Field(default=None)
    slot_level: Optional[int] = Field(default=None)
    ritual: bool = Field(default=False)
    feature_id: Optional[uuid.UUID] = Field(default=None)
    feature_amount: int = Field(default=1)
    # Sent on someone else's turn (a reaction).
    off_turn: bool = Field(default=False)
    status: str = Field(default="waiting", max_length=10, index=True)
    dm_note: Optional[str] = Field(default=None, max_length=240)
    # What the DM applied: [{"id", "name", "amount"}], with ``result_effect``.
    result: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    result_effect: Optional[str] = Field(default=None, max_length=10)
    changed: bool = Field(default=False)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    resolved_at: Optional[datetime] = Field(default=None)


# ── Boundary schemas ──────────────────────────────────────────────────────────


class TurnCallCreate(BaseModel):
    """A player's call, from the phone."""

    cost: Cost = "action"
    name: str = PydField(min_length=1, max_length=80)
    kind: str = PydField(default="", max_length=20)
    detail: Optional[str] = PydField(default=None, max_length=160)
    target_ids: list[uuid.UUID] = PydField(default_factory=list, max_length=12)
    attack_total: Optional[int] = PydField(default=None, ge=-20, le=80)
    attack_die: Optional[int] = PydField(default=None, ge=1, le=20)
    amount: Optional[int] = PydField(default=None, ge=0, le=999)
    effect: Effect = "none"
    damage_type: Optional[str] = PydField(default=None, max_length=30)
    note: Optional[str] = PydField(default=None, max_length=240)
    character_spell_id: Optional[uuid.UUID] = None
    slot_level: Optional[int] = PydField(default=None, ge=1, le=9)
    ritual: bool = False
    feature_id: Optional[uuid.UUID] = None
    feature_amount: int = PydField(default=1, ge=1, le=50)


class TurnTarget(BaseModel):
    """Someone in the fight a player may aim at: only those the players can see."""

    id: uuid.UUID
    name: str
    side: Literal["party", "foe", "other"]
    you: bool = False
    # Out of the fight (at 0 hit points).
    out: bool = False


class CallOutcome(BaseModel):
    """What one target took or got back, by name."""

    name: str
    amount: int


class TurnCallView(BaseModel):
    """A call as its own player sees it: no armour class, no hit points."""

    id: uuid.UUID
    cost: str
    name: str
    targets: list[str] = PydField(default_factory=list)
    attack_total: Optional[int] = None
    amount: Optional[int] = None
    effect: str = "none"
    note: Optional[str] = None
    status: str
    dm_note: Optional[str] = None
    result: list[CallOutcome] = PydField(default_factory=list)
    result_effect: Optional[str] = None
    changed: bool = False
    created_at: datetime
    resolved_at: Optional[datetime] = None


class CallTargetRead(BaseModel):
    """A target as the DM sees it on a waiting call."""

    id: uuid.UUID
    name: str
    type: str
    ac: Optional[int] = None
    hp_current: Optional[int] = None
    hp_max: Optional[int] = None
    # False when the row has left the fight since the call was sent.
    present: bool = True


class TurnCallRead(BaseModel):
    """A call as the DM sees it, with what is needed to rule on it."""

    id: uuid.UUID
    session_id: uuid.UUID
    character_id: uuid.UUID
    character_name: str
    cost: str
    name: str
    kind: str
    detail: Optional[str] = None
    targets: list[CallTargetRead] = PydField(default_factory=list)
    attack_total: Optional[int] = None
    attack_die: Optional[int] = None
    amount: Optional[int] = None
    effect: str = "none"
    damage_type: Optional[str] = None
    note: Optional[str] = None
    # What allowing it will spend, in words ("a 2nd-level slot, 1 left after"), or None.
    spends: Optional[str] = None
    # True when it was sent on another character's turn (a reaction, or a late call).
    off_turn: bool = False
    status: str
    dm_note: Optional[str] = None
    created_at: datetime


class RuledTarget(BaseModel):
    """One target of the DM's ruling and what it takes or gets back."""

    id: uuid.UUID
    amount: int = PydField(ge=0, le=999)


class TurnCallRuling(BaseModel):
    """The DM's answer to a call.

    Leave ``effect`` and ``targets`` out to allow it exactly as sent (every target the full
    amount). Send them to change who is hit, by how much, or to apply nothing.
    """

    allow: bool
    effect: Optional[Effect] = None
    targets: Optional[list[RuledTarget]] = PydField(default=None, max_length=12)
    # False allows it without spending the slot or the feature use it named.
    spend: bool = True
    dm_note: Optional[str] = PydField(default=None, max_length=240)
