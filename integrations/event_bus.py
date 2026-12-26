"""In-process pub/sub event bus for live sync (Plan 00026).

Used by services to emit ``pc.updated``-style events whenever a PC's
state changes. Subscribed to by the SSE endpoints in
``api/routers/stream.py`` so connected player views and DM HUDs can
refetch.

Design:
- Subscribers register a ``queue.SimpleQueue`` under one or more topics.
- ``publish(topic, event)`` enqueues the event for every subscriber of
  that topic, non-blocking. Slow/full subscribers drop events silently;
  React Query's window-focus refetch closes any state drift on resume.
- Topics are free-form strings. Convention:
    pc:{pcId}             — events for a single PC
    campaign:{campaignId} — events for any PC in a campaign

Single-process design — when we scale beyond one Render instance, swap
the backing store for Redis pub/sub. Public API (``subscribe``,
``unsubscribe``, ``publish``) is intentionally narrow to make that swap
trivial.
"""

from __future__ import annotations

import queue
import threading
from collections import deque
from collections.abc import Iterable
from typing import Any

# Type alias for events. Kept open so each event-emitting service can
# decide the shape, but conventionally:
#   {"type": "pc.updated", "pc_id": "...", "campaign_id": "..."}
Event = dict[str, Any]


class _EventBus:
    """In-process pub/sub. Thread-safe.

    Single module-level instance via ``event_bus`` below — do not
    instantiate elsewhere.
    """

    # Per-subscriber queue capacity. Bigger than expected burst (a long
    # rest restoring all features + slots for one PC fires ~6 events).
    _QUEUE_MAX = 64

    def __init__(self) -> None:
        """Initialize an empty bus with a re-entrant lock guarding the maps."""
        self._lock = threading.Lock()
        self._topics: dict[str, set[queue.Queue]] = {}

    def subscribe(self, topics: Iterable[str]) -> queue.Queue:
        """Register a new subscriber queue under the given topics.

        Args:
            topics: Iterable of topic strings to register the queue under.

        Returns:
            The subscriber's ``queue.Queue`` — read from this to receive
            events. Caller is responsible for calling ``unsubscribe`` on
            disconnect.
        """
        q: queue.Queue = queue.Queue(maxsize=self._QUEUE_MAX)
        with self._lock:
            for topic in topics:
                self._topics.setdefault(topic, set()).add(q)
        return q

    def unsubscribe(self, topics: Iterable[str], q: queue.Queue) -> None:
        """Remove a subscriber queue from the given topics.

        Args:
            topics: Iterable of topic strings to unregister.
            q: The queue returned by ``subscribe``.
        """
        with self._lock:
            for topic in topics:
                subs = self._topics.get(topic)
                if subs is None:
                    continue
                subs.discard(q)
                if not subs:
                    self._topics.pop(topic, None)

    def publish(self, topic: str, event: Event) -> int:
        """Publish an event to all subscribers of ``topic``.

        Non-blocking: if a subscriber's queue is full, the event is
        dropped for that subscriber (the client will pick up state on
        the next refocus/refetch).

        Args:
            topic: Topic string to publish to.
            event: Event payload. Typically contains a ``type`` field.

        Returns:
            Number of subscribers the event was successfully delivered to
            (not including those whose queues were full).
        """
        with self._lock:
            subs = list(self._topics.get(topic, ()))
        delivered = 0
        for q in subs:
            try:
                q.put_nowait(event)
                delivered += 1
            except queue.Full:
                continue
        return delivered

    def topic_count(self) -> int:
        """Return the number of topics with at least one subscriber.

        Useful for tests and ad-hoc introspection.
        """
        with self._lock:
            return len(self._topics)

    def subscriber_count(self, topic: str) -> int:
        """Return the number of subscribers for a given topic.

        Args:
            topic: Topic string to count.

        Returns:
            Number of registered subscriber queues, or 0 if none.
        """
        with self._lock:
            return len(self._topics.get(topic, ()))


# Module-level singleton — callers do ``from integrations.event_bus import event_bus``.
event_bus = _EventBus()


# ── Convenience publishers ────────────────────────────────────────────────────
# Services call these instead of constructing the topic + payload by hand,
# so the event taxonomy lives in one place.


def publish_pc_updated(
    pc_id: Any, campaign_id: Any, kind: str = "pc.updated", notice: str | None = None
) -> None:
    """Publish a PC-mutation event to both per-PC and per-campaign topics.

    Args:
        pc_id: UUID of the player character that changed.
        campaign_id: UUID of the owning campaign.
        kind: Event type label — defaults to ``"pc.updated"``. Use a
            more specific label (``"pc.spells.updated"``,
            ``"pc.features.updated"``, etc.) when the caller knows what
            React-Query keys to invalidate. The default is fine for
            "anything about this PC may have changed."
        notice: Optional sentence the player's phone shows ("Bram gave you a
            Potion of Healing", Plan 122). Only the PC's own topic carries it.
    """
    payload: Event = {
        "type": kind,
        "pc_id": str(pc_id),
        "campaign_id": str(campaign_id),
    }
    event_bus.publish(f"pc:{pc_id}", {**payload, "notice": notice} if notice else payload)
    event_bus.publish(f"campaign:{campaign_id}", payload)


def publish_session_combat_updated(session_id: Any, campaign_id: Any) -> None:
    """Publish a combat-tracker change event to the campaign topic.

    Args:
        session_id: UUID of the session whose combat tracker changed.
        campaign_id: UUID of the owning campaign.
    """
    payload: Event = {
        "type": "session.combat.updated",
        "session_id": str(session_id),
        "campaign_id": str(campaign_id),
    }
    event_bus.publish(f"campaign:{campaign_id}", payload)


def publish_dice_rolled(
    pc_ids: Any,
    campaign_id: Any,
    roll: dict[str, Any],
) -> None:
    """Fan a DM "table roll" out to every attending PC + the campaign (Plan 39).

    Players subscribe only to their own ``pc:{pc_id}`` topic, so a public
    dice roll is published to each attending PC's topic individually
    rather than to the campaign topic (which would expose other PCs'
    event traffic). The campaign topic also gets it so the HUD's own
    log stays in sync across DM tabs.

    Args:
        pc_ids: Iterable of player-character UUIDs to notify.
        campaign_id: UUID of the owning campaign.
        roll: Roll payload — label, detail, total, crit, fumble, roller.
    """
    payload: Event = {"type": "dice.rolled", "roll": roll}
    for pc_id in pc_ids:
        event_bus.publish(f"pc:{pc_id}", payload)
    event_bus.publish(f"campaign:{campaign_id}", payload)


def publish_pc_combat_updated(pc_id: Any, campaign_id: Any) -> None:
    """Publish a combat-state mutation event scoped to one PC (Plan 00037).

    Fires whenever the ``SessionCombatant`` row backing this PC changes:
    conditions added/removed, temp_hp, defeated flag, initiative reorder.
    The player view listens on its ``pc:{pc_id}`` stream and refetches
    the combat-state slice so the Conditions strip updates live.

    Args:
        pc_id: UUID of the player character.
        campaign_id: UUID of the owning campaign (also published so the
            DM HUD picks it up on the campaign stream).
    """
    payload: Event = {
        "type": "pc.combat.updated",
        "pc_id": str(pc_id),
        "campaign_id": str(campaign_id),
    }
    event_bus.publish(f"pc:{pc_id}", payload)
    event_bus.publish(f"campaign:{campaign_id}", payload)


def publish_pc_turn_changed(pc_id: Any, active: bool, **extra: Any) -> None:
    """Publish a per-PC turn-state change event (Plan 00028).

    Used when combat advances or is restarted: emit ``active=True`` to the
    PC whose turn just began and ``active=False`` to the PC whose turn just
    ended. The player view listens on its ``pc:{pcId}`` stream and toggles
    the "It's your turn!" banner.

    Args:
        pc_id: UUID of the player character whose turn just changed.
        active: True if it's now this PC's turn; False if it just ended.
        **extra: Optional extras (session_id, round, active_combatant_name).
    """
    payload: Event = {
        "type": "pc.turn.changed",
        "pc_id": str(pc_id),
        "active": active,
    }
    payload.update({k: (str(v) if k.endswith("_id") else v) for k, v in extra.items()})
    event_bus.publish(f"pc:{pc_id}", payload)


def publish_turn_call(
    pc_id: Any, campaign_id: Any, session_id: Any, notice: str | None = None
) -> None:
    """Say that a player's turn call was sent, taken back or ruled on (Plan 161).

    The payload names no target and carries no number: both sides re-read their own list.

    Args:
        pc_id: UUID of the character whose call it is.
        campaign_id: UUID of the owning campaign (the DM's screen listens there).
        session_id: UUID of the game session.
        notice: Optional sentence for the player's phone ("The DM allowed Longsword.").
    """
    mine: Event = {"type": "pc.call.updated", "pc_id": str(pc_id), "session_id": str(session_id)}
    event_bus.publish(f"pc:{pc_id}", {**mine, "notice": notice} if notice else mine)
    event_bus.publish(
        f"campaign:{campaign_id}",
        {
            "type": "session.calls.updated",
            "session_id": str(session_id),
            "campaign_id": str(campaign_id),
        },
    )


def publish_table_fx(
    session_id: Any,
    kind: str,
    ref_id: Any,
    amount: int | None = None,
    from_ref: Any = None,
    flavor: str | None = None,
) -> None:
    """Publish a combat-cinema effect to the table topic (Plan 61).

    Player-safe by construction: the payload carries a token reference and
    a DELTA only — never totals, never remaining HP. The table views render
    it as a transient effect (floating number, KO beat, stinger).

    Args:
        session_id: UUID of the session whose board should react.
        kind: "damage" | "heal" | "ko".
        ref_id: Token link — a character_id or session_combatant id.
        amount: Magnitude of the change (absolute value), if numeric.
        from_ref: Token link of whoever dealt it (Plan 113) — the active
            combatant when a fight is running — so the table can play the strike.
        flavor: The kind of hit ("weapon", "fire", "cold" …) for its colour.
    """
    payload: Event = {
        "type": "table.fx",
        "session_id": str(session_id),
        "kind": kind,
        "ref_id": str(ref_id),
    }
    if amount is not None:
        payload["amount"] = int(amount)
    if from_ref is not None:
        payload["from_ref"] = str(from_ref)
    if flavor:
        payload["flavor"] = str(flavor)
    event_bus.publish(f"table:{session_id}", payload)


def publish_table_updated(session_id: Any) -> None:
    """Notify the Table View that the projected surface changed (Plan 42).

    Published on the ``table:{session_id}`` topic; the full-screen Table View
    refetches its authoritative projection. No payload beyond the type/session
    is needed (and deliberately so — the table topic never carries stats).

    Args:
        session_id: UUID of the session whose table state changed.
    """
    event_bus.publish(
        f"table:{session_id}",
        {"type": "table.updated", "session_id": str(session_id)},
    )


def publish_duel_updated(duel_id: Any, up_pc_id: Any = None) -> None:
    """Notify both phones in a duel that the fight moved on (Plan 104).

    Published on the ``duel:{duel_id}`` topic. Carries only the id and whose
    turn it is — everyone in the duel refetches the fight itself, which the
    server has been holding all along.

    Args:
        duel_id: UUID of the duel.
        up_pc_id: The character whose turn it now is, if the fight is still on.
    """
    event_bus.publish(
        f"duel:{duel_id}",
        {
            "type": "duel.updated",
            "duel_id": str(duel_id),
            "up_pc_id": str(up_pc_id) if up_pc_id else None,
        },
    )


def publish_duel_called(pc_id: Any, duel_id: Any, host_name: str = "") -> None:
    """Tell one character's phone it has been called out to a duel (Plan 104).

    Published on that character's own ``pc:{pc_id}`` topic, which their sheet
    and arena are already listening to.

    Args:
        pc_id: UUID of the character being called out.
        duel_id: UUID of the duel they have a seat in.
        host_name: Who called it, for the banner.
    """
    event_bus.publish(
        f"pc:{pc_id}",
        {
            "type": "duel.called",
            "pc_id": str(pc_id),
            "duel_id": str(duel_id),
            "host_name": host_name,
        },
    )


_RECENT_ROLLS: dict[str, deque] = {}


def publish_table_roll(
    session_id: Any,
    roller: str,
    die: str,
    rolls: list[int],
    modifier: int,
    total: int,
    label: str | None = None,
) -> None:
    """Broadcast a player dice roll to the table surfaces (Plan 66).

    Server-rolled and player-safe: carries only the roll itself, never
    sheet stats.

    Args:
        session_id: UUID of the session whose board should show the roll.
        roller: Display name of who rolled.
        die: Die code, e.g. "d20".
        rolls: The individual die results.
        modifier: Flat modifier added to the sum.
        total: Sum of rolls + modifier.
        label: Optional label, e.g. "Stealth".
    """
    payload: Event = {
        "type": "table.roll",
        "session_id": str(session_id),
        "roller": roller,
        "die": die,
        "rolls": list(rolls),
        "modifier": int(modifier),
        "total": int(total),
    }
    if label:
        payload["label"] = str(label)[:60]
    # Plan 85 — keep the last few so a late joiner (or a refresh) sees them.
    _RECENT_ROLLS.setdefault(str(session_id), deque(maxlen=20)).append(dict(payload))
    event_bus.publish(f"table:{session_id}", payload)


def recent_table_rolls(session_id: Any) -> list[dict[str, Any]]:
    """The last rolls on a table, oldest first (in-memory, per process).

    Args:
        session_id: UUID of the session.

    Returns:
        Up to 20 ``table.roll`` payloads.
    """
    return list(_RECENT_ROLLS.get(str(session_id), ()))


def publish_table_ping(
    session_id: Any,
    x: float,
    y: float,
    kind: str | None = None,
    amount: int | None = None,
) -> None:
    """Fan a transient DM ping/FX event to every table surface (Plans 42/46).

    Without a kind this is the classic "look here" ping. With a kind it is a
    broadcast effect: spell bursts (fire/frost/heal/arcane), hit markers
    (with a damage amount), or soundboard stingers (howl/thunder/sting).

    Args:
        session_id: UUID of the session.
        x: X in image-pixel coordinates.
        y: Y in image-pixel coordinates.
        kind: Optional effect kind; None = plain ping.
        amount: Optional number shown with 'hit' effects.
    """
    payload: dict[str, Any] = {"type": "table.ping", "x": x, "y": y}
    if kind:
        payload["kind"] = kind
    if amount is not None:
        payload["amount"] = amount
    event_bus.publish(f"table:{session_id}", payload)
