"""Player-scope service (Plan 00025).

Thin authz-and-shape layer between ``api/routers/play.py`` and the
existing services. The model:

    Player URL = /play/{pcId}
    The UUID is the implicit secret. DM shares each URL out of band to
    the player who owns the character.

The player_service:
1. Looks up the PC by ID (raises NotFound if missing).
2. Resolves the DM email from the campaign (so the existing services'
   authz model still works — we impersonate the DM under the hood).
3. Dispatches to the existing service.

This preserves all business logic in one place (the existing services),
and confines the player-side "you can only see/touch this one PC" rule
to the player_service.

Player write scope:
- HP damage / heal (temp-HP waterfall)
- Death saves
- Hit dice spend
- Spell slot expend (per level)
- Class feature use spend
- Inspiration toggle, concentration drop, exhaustion adjust, currency
  set, the player's own name (via PATCH /state; the name in Plan 128)
- Equip / unequip own gear, appearance notes (Plan 48)
- Notes on the character, and feedback to the QuestLab team (Plan 128)

Forbidden in player scope (DM only):
- Create / delete / edit identity of any PC
- Attune (DM-managed)
- Spell knowledge changes (DM-managed)
- Anything touching other PCs or campaigns
"""

from __future__ import annotations

import hmac
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Optional

from pydantic import BaseModel, StringConstraints
from sqlmodel import Session

from db.repos.campaign_repo import CampaignRepo
from db.repos.character_repo import CharacterRepo
from domain.character import PlayerCharacter
from services import character_service, feature_service, spellcasting_service


class PlayLinkReplaced(Exception):
    """A player link that no longer opens the sheet (SEC-002).

    Either a pre-token UUID link past its grace period or one the DM reset.
    Carries the campaign so the page can point the player at the join page
    instead of a dead end.
    """

    def __init__(self, campaign_id: uuid.UUID) -> None:
        """Remember the campaign the old link belonged to."""
        super().__init__("This player link was replaced.")
        self.campaign_id = campaign_id


def _legacy_uuid_open(pc: PlayerCharacter) -> bool:
    """True while a pre-token PC still opens by its UUID (the SEC-002 grace period).

    A PC with no token at all (made by old code during a deploy, after the
    migration's backfill) also opens by UUID until the DM resets its link.
    """
    if not pc.play_token:
        return True
    until = pc.legacy_uuid_until
    if until is None:
        return False
    if until.tzinfo is None:  # DuckDB can hand back a naive value
        until = until.replace(tzinfo=UTC)
    return datetime.now(UTC) < until


def resolve_play_key(db: Session, key: str) -> uuid.UUID:
    """Turn the secret in a ``/play/{key}`` link into the PC's id (SEC-002).

    The key is the PC's ``play_token``. A bare UUID is accepted only for PCs
    made before tokens, until their grace period ends or the DM resets the
    link. Tokens are looked up first, so a token that happens to look like a
    UUID still works.

    Args:
        db: Active database session.
        key: The path segment from the player's link.

    Returns:
        The PC's UUID, for the service calls that follow.

    Raises:
        LookupError: If no character matches.
        PlayLinkReplaced: If the key is an old UUID link that no longer opens.
    """
    key = (key or "").strip()
    if not key or len(key) > 64:
        raise LookupError("Character not found.")
    pc = CharacterRepo.get_by_play_token(db, key)
    if pc is not None:
        return pc.id
    try:
        pc_id = uuid.UUID(key)
    except ValueError:
        raise LookupError("Character not found.") from None
    pc = CharacterRepo.get_by_id(db, pc_id)
    if pc is None:
        raise LookupError("Character not found.")
    if _legacy_uuid_open(pc):
        return pc.id
    raise PlayLinkReplaced(pc.campaign_id)


def play_link(db: Session, pc_id: uuid.UUID) -> dict[str, Any]:
    """The current link secret for a PC the caller already reached (SEC-002 upgrade).

    A phone that opened an old UUID link during the grace period swaps its
    address for the token link with this, so it keeps working afterwards.

    Args:
        db: Active database session.
        pc_id: The PC, already resolved from a valid key.

    Returns:
        ``{"play_key": token, "pc_id": ..., "campaign_id": ...}`` — the id is
        the character's identity (for "is this my token / my seat"), not a key.
    """
    pc = _get_pc_or_raise(db, pc_id)
    return {
        "play_key": pc.play_token or str(pc.id),
        "pc_id": str(pc.id),
        "campaign_id": str(pc.campaign_id),
    }


def _get_pc_or_raise(db: Session, pc_id: uuid.UUID) -> PlayerCharacter:
    """Return the PC row by ID or raise ValueError."""
    pc = CharacterRepo.get_by_id(db, pc_id)
    if pc is None:
        raise ValueError(f"Character {pc_id} not found.")
    return pc


def _dm_email_for(db: Session, pc_id: uuid.UUID) -> str:
    """Look up the owning DM's email for a PC.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.

    Returns:
        Email of the DM that owns the campaign this PC belongs to.

    Raises:
        ValueError: If the PC or its campaign is not found.
    """
    pc = _get_pc_or_raise(db, pc_id)
    campaign = CampaignRepo.get_by_id(db, pc.campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign {pc.campaign_id} not found.")
    return campaign.dm_email


# ── Reads ──────────────────────────────────────────────────────────────────────


def get_character(db: Session, pc_id: uuid.UUID):
    """Read a PC (player-scope)."""
    dm = _dm_email_for(db, pc_id)
    return character_service.get_character(db, pc_id, dm)


def spellcasting_stats(db: Session, pc_id: uuid.UUID) -> dict[str, Any]:
    """Computed spell DC / attack bonus for a PC."""
    pc = _get_pc_or_raise(db, pc_id)
    return character_service.spellcasting_stats(pc)


def skill_bonuses(db: Session, pc_id: uuid.UUID) -> dict[str, int]:
    """Computed skill bonuses for a PC."""
    dm = _dm_email_for(db, pc_id)
    pc = character_service.get_character(db, pc_id, dm)
    return character_service.compute_skill_bonuses(pc)


# Items that add a flat bonus to ALL saving throws while equipped AND
# attuned. Matched by exact catalog name.
_SAVE_BONUS_ITEMS: dict[str, int] = {
    "Cloak of Protection": 1,
    "Ring of Protection": 1,
}


def saving_throws(db: Session, pc_id: uuid.UUID) -> dict[str, int]:
    """Computed saving-throw bonuses for a PC.

    Base bonuses (ability mod + proficiency) plus any flat all-saves bonus
    from equipped-and-attuned protection items (Cloak/Ring of Protection).
    """
    from db.repos.item_repo import ItemRepo
    from services import inventory_service

    dm = _dm_email_for(db, pc_id)
    pc = character_service.get_character(db, pc_id, dm)
    saves = character_service.compute_saving_throws(pc)

    bonus = 0
    for row in inventory_service.list_for_character(db, pc_id, dm):
        if not (row.equipped and row.attuned):
            continue
        item = ItemRepo.get_by_id(db, row.item_id)
        if item is not None:
            bonus += _SAVE_BONUS_ITEMS.get(item.name, 0)
    if bonus:
        saves = {k: v + bonus for k, v in saves.items()}
    return saves


def slot_state(db: Session, pc_id: uuid.UUID):
    """Read this PC's spell slot state."""
    dm = _dm_email_for(db, pc_id)
    return spellcasting_service.slot_state(db, pc_id, dm)


def list_spells(db: Session, pc_id: uuid.UUID):
    """List this PC's known/prepared spells, enriched with full spell details.

    Plan 39 — players want to see "what does Searing Smite do?" on their
    phones, not just the name. Each row is the CharacterSpell join row
    plus the full Spell description / range / components / damage / etc.
    """
    from db.repos.spell_repo import SpellRepo

    dm = _dm_email_for(db, pc_id)
    rows = spellcasting_service.list_known_for_character(db, pc_id, dm)
    out: list[dict[str, Any]] = []
    for r in rows:
        spell = SpellRepo.get_by_id(db, r.spell_id)
        if spell is None:
            continue
        out.append(
            {
                "id": str(r.id),
                "spell_id": str(r.spell_id),
                "prepared": r.prepared,
                "name": spell.name,
                "level": spell.level,
                "school": spell.school,
                "casting_time": spell.casting_time,
                "range": spell.range,
                "components_v": spell.components_v,
                "components_s": spell.components_s,
                "components_m": spell.components_m,
                "duration": spell.duration,
                "is_ritual": spell.is_ritual,
                "is_concentration": spell.is_concentration,
                "description": spell.description,
                "higher_levels": spell.higher_levels,
                "damage_dice": spell.damage_dice,
                "damage_type": spell.damage_type,
                "save_ability": spell.save_ability,
                "attack_type": spell.attack_type,
            }
        )
    return out


def list_features(db: Session, pc_id: uuid.UUID):
    """List this PC's class features with current usage."""
    dm = _dm_email_for(db, pc_id)
    return feature_service.list_for_character(db, pc_id, dm)


def list_inventory(db: Session, pc_id: uuid.UUID):
    """List this PC's inventory."""
    from services import inventory_service

    dm = _dm_email_for(db, pc_id)
    return inventory_service.list_for_character(db, pc_id, dm)


def list_visible_npcs(db: Session, pc_id: uuid.UUID) -> list[dict[str, Any]]:
    """Return campaign NPCs as a player-safe projection (Plan 38 P3-3).

    Strips DM-facing fields (secret, motivation, dialog_hooks, notes,
    tags, monster_stat_block_id) and returns only what a player would
    plausibly know after meeting the NPC: portrait, name, role, race,
    appearance, location, status.

    No DM-controlled "revealed" toggle yet — for the MVP we trust that
    the DM only seeds NPCs the players have met. Future enhancement:
    add an ``is_revealed`` flag on the Npc model and filter here.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.

    Returns:
        List of NPC dicts (sorted by name), safe to expose on /play/.
    """
    pc = _get_pc_or_raise(db, pc_id)
    from db.repos.npc_repo import NpcRepo

    npcs = NpcRepo.list_by_campaign(db, pc.campaign_id)
    # Plan 38 P3-3 — DM-controlled visibility. Filter hidden NPCs server
    # side so even a curious player hitting /api/play/{id}/npcs can't see
    # the names/portraits of NPCs the DM hasn't revealed yet.
    visible = [n for n in npcs if getattr(n, "is_revealed", False)]
    return [
        {
            "id": str(npc.id),
            "name": npc.name,
            "role": npc.role,
            "race": npc.race,
            "appearance": npc.appearance,
            "location": npc.location,
            "status": npc.status.value if hasattr(npc.status, "value") else npc.status,
            # Plan 91 — the true form replaces the disguise once the DM reveals it.
            "portrait_url": (
                npc.true_form_url
                if getattr(npc, "true_form_revealed", False) and npc.true_form_url
                else npc.portrait_url
            ),
        }
        for npc in sorted(visible, key=lambda n: n.name)
    ]


def combat_state(db: Session, pc_id: uuid.UUID) -> dict[str, Any]:
    """Return the PC's active-combat conditions and temp HP (Plan 00037).

    If any session is currently in active combat and this PC has a
    ``SessionCombatant`` row in it, returns
    ``{in_combat: True, conditions, defeated, calls}``. Otherwise returns
    ``{in_combat: False, conditions: <the PC's lasting conditions>, defeated:
    False}`` (UX-001: a poison that outlasts the fight still shows).

    temp_hp is NOT included here — it lives on the PlayerCharacter row and
    is already exposed via the main GET /play/{pc_id} payload.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.

    Returns:
        Combat-state dict suitable for JSON serialization.
    """
    pc = _get_pc_or_raise(db, pc_id)
    from db.repos.session_repo import SessionCombatantRepo

    found = SessionCombatantRepo.find_combatant_in_active_combat(db, pc_id)
    if found is None:
        return {"in_combat": False, "conditions": list(pc.conditions or []), "defeated": False}
    game_session, combatant = found
    return {
        "in_combat": True,
        "conditions": list(combatant.conditions or []),
        "defeated": bool(combatant.defeated),
        # Plan 162 — whether this session takes turn calls from the phone.
        "calls": getattr(game_session, "player_calls", True) is not False,
    }


def _initiative_order(db: Session, game_session: Any, pc_id: uuid.UUID) -> list[dict[str, Any]]:
    """The running fight's order for a player's phone (Plan 122): names, rolls, sides.

    Plan 153 — a row whose token the players have not been shown is left out.
    """
    from db.repos.session_repo import SessionCombatantRepo
    from services import table_stage

    sides = {"pc": "party", "monster": "foe"}
    unshown = table_stage.unshown_for_session(db, game_session.id)
    rows = sorted(
        (
            c
            for c in SessionCombatantRepo.list_for_session(db, game_session.id)
            if str(c.id) not in unshown
        ),
        key=lambda c: c.sort_index,
    )
    return [
        {
            "name": c.name,
            "initiative": c.initiative_roll,
            "side": sides.get(c.type, "other"),
            "you": c.character_id == pc_id,
            "current": c.id == game_session.combat_active_combatant_id,
            "defeated": bool(c.defeated),
        }
        for c in rows
    ]


def turn_state(db: Session, pc_id: uuid.UUID) -> dict[str, Any]:
    """Return whether it's currently this PC's turn (Plan 00028).

    If any session currently has this PC as the active combatant, returns
    ``{active: True, session_id, round, active_combatant_name}``. Otherwise
    returns ``{active: False}``.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.

    Returns:
        Turn-state dict suitable for direct JSON serialization.
    """
    # Confirm the PC exists; ignore the result.
    _get_pc_or_raise(db, pc_id)
    from db.repos.session_repo import SessionCombatantRepo

    found = SessionCombatantRepo.find_active_for_character(db, pc_id)
    if found is None:
        # Plan 85 — not your turn: say whose it is, so the sheet isn't silent.
        pc = _get_pc_or_raise(db, pc_id)
        target = _live_session_for(db, pc.campaign_id)
        if (
            target is not None
            and getattr(target, "combat_state", "idle") == "running"
            and target.combat_active_combatant_id
        ):
            active = next(
                (
                    c
                    for c in SessionCombatantRepo.list_for_session(db, target.id)
                    if c.id == target.combat_active_combatant_id
                ),
                None,
            )
            if active is not None:
                from services import table_stage

                # Plan 153 — whoever is up may be someone the players have not seen.
                unseen = str(active.id) in table_stage.unshown_for_session(db, target.id)
                return {
                    "active": False,
                    "session_id": str(target.id),
                    "round": target.combat_round,
                    "active_combatant_name": None if unseen else active.name,
                    "order": _initiative_order(db, target, pc_id),
                }
        return {"active": False}
    game_session, combatant = found
    return {
        "active": True,
        "session_id": str(game_session.id),
        "round": game_session.combat_round,
        "active_combatant_name": combatant.name,
        "order": _initiative_order(db, game_session, pc_id),
    }


# ── Writes (table-state actions) ──────────────────────────────────────────────


def apply_damage(db: Session, pc_id: uuid.UUID, amount: int) -> PlayerCharacter:
    """Player applies damage to themselves (temp-HP waterfall)."""
    dm = _dm_email_for(db, pc_id)
    return character_service.apply_damage(db, pc_id, amount, dm)


def apply_healing(db: Session, pc_id: uuid.UUID, amount: int) -> PlayerCharacter:
    """Player heals themselves (clamped to hp_max)."""
    dm = _dm_email_for(db, pc_id)
    return character_service.apply_healing(db, pc_id, amount, dm)


def resolve_death_save(db: Session, pc_id: uuid.UUID, d20: int) -> PlayerCharacter:
    """Player resolves a death save (2024 RAW)."""
    dm = _dm_email_for(db, pc_id)
    return character_service.resolve_death_save(db, pc_id, d20, dm)


def spend_hit_dice(db: Session, pc_id: uuid.UUID, count: int) -> PlayerCharacter:
    """Player spends N hit dice (short-rest healing)."""
    dm = _dm_email_for(db, pc_id)
    return character_service.spend_hit_dice(db, pc_id, count, dm)


def expend_spell_slot(db: Session, pc_id: uuid.UUID, level: int):
    """Player expends one slot of the given level."""
    dm = _dm_email_for(db, pc_id)
    return spellcasting_service.expend_slot(db, pc_id, level, dm)


def restore_spell_slot(db: Session, pc_id: uuid.UUID, level: int):
    """Player restores one slot of the given level (rarely used)."""
    dm = _dm_email_for(db, pc_id)
    return spellcasting_service.restore_slot(db, pc_id, level, dm)


def spend_feature(db: Session, pc_id: uuid.UUID, character_feature_id: uuid.UUID, amount: int = 1):
    """Player spends uses of a class feature they own.

    The feature row must belong to this PC (SEC-006): a player link can't spend
    another character's Second Wind or Channel Divinity. ``amount`` is for pools
    (Lay on Hands spends any number of its points at once, Plan 128).
    """
    from db.repos.class_feature_repo import CharacterFeatureRepo

    row = CharacterFeatureRepo.get_by_id(db, character_feature_id)
    if row is None or row.character_id != pc_id:
        raise ValueError("That feature isn't on this character.")
    dm = _dm_email_for(db, pc_id)
    return feature_service.spend_use(db, character_feature_id, dm, amount=amount)


# ── Bounded player-state PATCH ────────────────────────────────────────────────


# Only these fields can be set via the player /state endpoint. Everything
# else (level, class, scores, identity, etc.) is DM-only.
_PLAYER_PATCHABLE = {
    "temp_hp",
    "heroic_inspiration",
    "concentration_on",
    "exhaustion",
    "cp",
    "sp",
    "ep",
    "gp",
    "pp",
    # Plan 128 — "What should we call you?": the player names themselves.
    "player_name",
}


class _PlayerNameField(BaseModel):
    """The player's own name as the phone sends it: 1-100 characters once trimmed."""

    player_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]


def patch_state(db: Session, pc_id: uuid.UUID, fields: dict[str, Any]) -> PlayerCharacter:
    """Apply a bounded player-side PATCH to a PC.

    Only fields the player legitimately controls at the table are
    accepted. Anything else (level, scores, class, etc.) raises
    PermissionError so a tampered request can't escalate.

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        fields: Partial state dict.

    Returns:
        Updated PlayerCharacter row.

    Raises:
        PermissionError: If the dict contains a field not in the
            player-allowed set.
        pydantic.ValidationError: If a value is out of bounds (a player name
            must be 1-100 characters once trimmed).
        ValueError: If the PC is not found.
    """
    rejected = set(fields) - _PLAYER_PATCHABLE
    if rejected:
        raise PermissionError(f"Player scope cannot modify: {sorted(rejected)}. Ask the DM.")
    if "player_name" in fields:
        named = _PlayerNameField.model_validate({"player_name": fields["player_name"]})
        fields = {**fields, "player_name": named.player_name}
    dm = _dm_email_for(db, pc_id)
    from domain.character import PlayerCharacterUpdate

    update = PlayerCharacterUpdate.model_validate(fields)
    character_service.update_character(db, pc_id, dm, update)
    return _get_pc_or_raise(db, pc_id)


# ---------------------------------------------------------------------------
# Plan 00048 — gear and appearance (the paper-doll)
# ---------------------------------------------------------------------------

# Player-editable appearance length cap.
_APPEARANCE_MAX = 1500

# Keyword → equipment slot, checked most-specific first. A row that matches
# nothing is a non-slot carried item (potion, scroll, provisions) and shows
# in the pack only. Drives the Diablo-style paper-doll (Plan 48 revision).
_SLOT_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ("off_hand", ("shield",)),
    ("ring", ("ring", "signet", "band")),
    ("neck", ("amulet", "necklace", "pendant", "periapt", "medallion", "torc", "brooch")),
    ("head", ("helm", "helmet", "hat", "cap", "circlet", "crown", "hood", "coif", "mask")),
    ("feet", ("boot", "greave", "sabaton", "shoe", "sandal", "slipper")),
    ("hands", ("glove", "gauntlet", "bracer", "vambrace", "mitt")),
    ("back", ("cloak", "cape", "mantle", "shawl", "wrap")),
    (
        "body",
        (
            "armor",
            "armour",
            "mail",
            "plate",
            "breastplate",
            "cuirass",
            "leather",
            "hide",
            "robe",
            "vestment",
            "tunic",
            "chestpiece",
        ),
    ),
    (
        "main_hand",
        (
            "sword",
            "axe",
            "bow",
            "dagger",
            "mace",
            "spear",
            "staff",
            "wand",
            "hammer",
            "flail",
            "glaive",
            "halberd",
            "rapier",
            "scimitar",
            "club",
            "sling",
            "crossbow",
            "whip",
            "javelin",
            "trident",
            "blade",
            "quarterstaff",
            "morningstar",
            "pike",
            "lance",
            "warhammer",
            "greatsword",
            "longsword",
            "shortsword",
            "handaxe",
            "greataxe",
            "maul",
            "sickle",
        ),
    ),
]


def _equip_slot(item_type: str, name: str) -> str | None:
    """Map an item to a paper-doll slot, or None if it isn't slotted gear.

    Matches keywords against word *prefixes* (so "boots" hits "boot" but
    "adventuring" does not hit "ring") rather than raw substrings.

    Args:
        item_type: The catalog item_type ("Weapon", "Armor", "Ring"...).
        name: The item name (carries most of the signal for gear).

    Returns:
        A slot key (head/body/hands/feet/back/main_hand/off_hand/neck/ring)
        or None for carried, non-equippable items.
    """
    tokens = re.findall(r"[a-z]+", f"{item_type} {name}".lower())
    for slot, words in _SLOT_KEYWORDS:
        if any(tok.startswith(w) for tok in tokens for w in words):
            return slot
    # A weapon/armor type that dodged the keyword lists still gets a home.
    t = item_type.lower()
    if "weapon" in t:
        return "main_hand"
    if "armor" in t or "armour" in t:
        return "body"
    return None


def list_gear(db: Session, pc_id: uuid.UUID) -> list[dict[str, Any]]:
    """Inventory rows joined with catalog item details for the character screen.

    Args:
        db: Active database session.
        pc_id: UUID of the PC.

    Returns:
        One dict per inventory row: ids, name/type/rarity/image from the
        catalog, quantity/equipped/attuned/notes from the row, the item's
        detail fields (description, value, weapon stats) for the tap-to-
        inspect panel, plus the derived paper-doll ``slot`` (None for
        carried, non-equippable items).
    """
    from db.repos.item_repo import ItemRepo
    from services import inventory_service
    from services.attack_service import mastery_for
    from services.shop_service import sell_price_gp

    dm = _dm_email_for(db, pc_id)
    pc = _get_pc_or_raise(db, pc_id)
    gear: list[dict[str, Any]] = []
    for row in inventory_service.list_for_character(db, pc_id, dm):
        item = ItemRepo.get_by_id(db, row.item_id)
        if item is None:
            continue
        gear.append(
            {
                "character_item_id": str(row.id),
                "item_id": str(item.id),
                "name": item.name,
                "item_type": item.item_type,
                "rarity": item.rarity.value if hasattr(item.rarity, "value") else item.rarity,
                "description": item.description,
                "image_url": item.image_url,
                "is_magic": item.is_magic,
                "attunement_required": item.attunement_required,
                "value_gp": item.value_gp,
                # Weapon stats (None for non-weapons) — tap-to-inspect panel.
                "weapon_category": item.weapon_category,
                "damage_die": item.damage_die,
                "damage_type": item.damage_type,
                "weapon_properties": item.weapon_properties,
                "versatile_damage": item.versatile_damage,
                "weapon_range": item.weapon_range,
                # Plan 131 — no weapon mastery for a PC on the 2014 rules.
                "mastery": mastery_for(item, pc),
                "quantity": row.quantity,
                "equipped": row.equipped,
                "attuned": row.attuned,
                # Row notes are player-visible by convention (the raw
                # /play inventory route already returns them).
                "notes": row.notes,
                "slot": _equip_slot(item.item_type, item.name),
                # What a vendor pays per unit (None = won't buy) — Plan 51.
                "sell_gp": sell_price_gp(item),
            }
        )
    return gear


def set_appearance(db: Session, pc_id: uuid.UUID, appearance: str) -> PlayerCharacter:
    """Save the player's own appearance notes (paper-doll customization).

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        appearance: Free-text look description (capped at 1500 chars).

    Returns:
        The refreshed PC row.
    """
    from domain.character import PlayerCharacterUpdate

    _get_pc_or_raise(db, pc_id)
    dm = _dm_email_for(db, pc_id)
    text = appearance.strip()[:_APPEARANCE_MAX]
    character_service.update_character(db, pc_id, dm, PlayerCharacterUpdate(appearance=text))
    return _get_pc_or_raise(db, pc_id)


def set_equipped(db: Session, pc_id: uuid.UUID, character_item_id: uuid.UUID, equipped: bool):
    """Player equip/unequip — only rows belonging to this PC.

    Args:
        db: Active database session.
        pc_id: UUID of the PC (capability scope).
        character_item_id: UUID of the inventory row.
        equipped: New equipped state.

    Returns:
        The updated inventory row.

    Raises:
        ValueError: If the row doesn't exist.
        PermissionError: If the row belongs to a different character.
    """
    from db.repos.character_item_repo import CharacterItemRepo
    from services import inventory_service

    _get_pc_or_raise(db, pc_id)
    row = CharacterItemRepo.get_by_id(db, character_item_id)
    if row is None:
        raise ValueError(f"Inventory row {character_item_id} not found.")
    if row.character_id != pc_id:
        raise PermissionError("That item belongs to a different character.")
    dm = _dm_email_for(db, pc_id)
    return inventory_service.set_equipped(db, character_item_id, equipped, dm)


def get_campaign_name(db: Session, pc_id: uuid.UUID) -> dict[str, str]:
    """Player-safe campaign name for the PC's share card (Plan 68).

    Args:
        db: Active database session.
        pc_id: UUID of the PC.

    Returns:
        ``{"name": <campaign name>}``.

    Raises:
        ValueError: If the PC or campaign is unknown.
    """
    pc = _get_pc_or_raise(db, pc_id)
    campaign = CampaignRepo.get_by_id(db, pc.campaign_id)
    if campaign is None:
        raise ValueError("Campaign not found.")
    return {"name": campaign.name}


def _live_session_for(db: Session, campaign_id: uuid.UUID):
    """The session a player's phone should talk to (Plans 66/83).

    The campaign's newest IN_PROGRESS session, else its newest session, else None.
    """
    from db.repos.adventure_repo import AdventureRepo
    from db.repos.session_repo import SessionRepo
    from domain.enums import SessionStatus

    sessions = []
    for adventure in AdventureRepo.list_by_campaign(db, campaign_id):
        sessions.extend(SessionRepo.list_by_adventure(db, adventure.id))
    if not sessions:
        return None
    live = [g for g in sessions if g.status == SessionStatus.IN_PROGRESS]
    pool = live or sessions
    return max(pool, key=lambda g: (g.session_number, g.id.hex))


def live_session(db: Session, pc_id: uuid.UUID) -> dict[str, Any]:
    """Where the table is tonight, for the phone's "open the table" link (Plan 83).

    Args:
        db: Active database session.
        pc_id: UUID of the player character.

    Returns:
        ``{"session_id", "title"}`` — both None when the campaign has no sessions.
    """
    pc = _get_pc_or_raise(db, pc_id)
    target = _live_session_for(db, pc.campaign_id)
    return {
        "session_id": str(target.id) if target else None,
        "title": target.title if target else None,
    }


def throw_dice(
    db: Session,
    pc_id: uuid.UUID,
    die: str,
    count: int = 1,
    modifier: int = 0,
    label: str | None = None,
    mode: str = "normal",
    real: list[int] | None = None,
) -> dict[str, Any]:
    """Roll dice server-side and land them on the live table (Plan 66, Plan 122).

    The server is the authority (SystemRandom) — phones only ask. The
    roll broadcasts on the table topic of the PC's live session:
    the campaign's newest IN_PROGRESS session, else its newest session.

    Args:
        db: Active database session.
        pc_id: UUID of the rolling PC.
        die: Die code ("d4".."d100").
        count: Number of dice (1-10).
        modifier: Flat modifier (-20..20).
        label: Optional roll label, e.g. "Stealth".
        mode: "normal", or "advantage"/"disadvantage" — one d20 rolled twice, keep one.
        real: What physical dice showed; logged as-is, nothing is rolled.

    Returns:
        ``{"die", "rolls", "kept", "mode", "real", "modifier", "total", "session_id"}``.

    Raises:
        ValueError: If the PC is unknown or the campaign has no sessions.
    """
    import random

    from integrations.event_bus import publish_table_roll

    pc = _get_pc_or_raise(db, pc_id)
    target = _live_session_for(db, pc.campaign_id)
    if target is None:
        raise ValueError("No sessions in this campaign yet — ask your DM.")

    rng = random.SystemRandom()
    sides = int(die[1:])
    n = 2 if mode != "normal" else count
    rolls = list(real) if real else [rng.randint(1, sides) for _ in range(n)]
    if mode == "advantage":
        kept = [max(rolls)]
    elif mode == "disadvantage":
        kept = [min(rolls)]
    else:
        kept = rolls
    total = sum(kept) + modifier
    shown = label or f"{count}{die}"
    if mode != "normal":
        shown = f"{shown} ({mode})"
    if real:
        shown = f"{shown}, real dice"
    publish_table_roll(
        target.id,
        roller=pc.character_name,
        die=die,
        rolls=rolls,
        modifier=modifier,
        total=total,
        label=shown[:60],
    )
    # Plan 85 — the rest of the party sees it on their phones too (Priya).
    from db.repos.character_repo import CharacterRepo
    from integrations.event_bus import publish_dice_rolled

    mates = [p.id for p in CharacterRepo.list_by_campaign(db, pc.campaign_id) if p.id != pc.id]
    publish_dice_rolled(
        mates,
        pc.campaign_id,
        {
            "label": shown[:40],
            "detail": f"[{', '.join(map(str, rolls))}]" + (f" {modifier:+d}" if modifier else ""),
            "total": total,
            "crit": len(kept) == 1 and sides == 20 and kept[0] == 20,
            "fumble": len(kept) == 1 and sides == 20 and kept[0] == 1,
            "roller": pc.character_name,
        },
    )
    return {
        "die": die,
        "rolls": rolls,
        "kept": kept,
        "mode": mode,
        "real": bool(real),
        "modifier": modifier,
        "total": total,
        "session_id": str(target.id),
    }


def buy_item(db: Session, pc_id: uuid.UUID, shop_item_id: uuid.UUID):
    """Buy a stocked shop item with this PC's coin (Plan 50).

    Thin player-scope dispatch — the marketplace rules (campaign match,
    coin-vs-bargain, stock, purse math) live in shop_service.purchase.

    Args:
        db: Active database session.
        pc_id: UUID of the buying PC.
        shop_item_id: UUID of the shop_items row.

    Returns:
        The PurchaseReceipt.
    """
    from services import shop_service

    _get_pc_or_raise(db, pc_id)
    return shop_service.purchase(db, pc_id, shop_item_id)


def sell_item(db: Session, pc_id: uuid.UUID, character_item_id: uuid.UUID):
    """Sell one unit of an inventory row to a vendor (Plan 51).

    Args:
        db: Active database session.
        pc_id: UUID of the selling PC.
        character_item_id: UUID of the character_items row.

    Returns:
        The SellReceipt.
    """
    from services import shop_service

    _get_pc_or_raise(db, pc_id)
    return shop_service.sell(db, pc_id, character_item_id)


def join_roster(db: Session, campaign_id: uuid.UUID) -> list[dict[str, Any]]:
    """Player-safe party roster for the QR join page (Plan 63).

    Capability trust model: the campaign UUID (plus the join code, when the
    DM set one) is the party's door, shown only in the room. A row carries the
    character's link secret (``key``, SEC-002) only until a player has that
    character (Plan 139). After that ``key`` is None and it opens only from its
    own link, so the list can't open someone else's phone. Names + portraits
    only — no stats, no UUIDs.

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.

    Returns:
        [{"key", "claimed", "character_name", "player_name", "portrait_url",
        "character_class"}] sorted by character name.
    """
    campaign = CampaignRepo.get_by_id(db, campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign {campaign_id} not found.")
    pcs = CharacterRepo.list_by_campaign(db, campaign_id)
    return sorted(
        (
            {
                "key": None if pc.claimed_at else (pc.play_token or str(pc.id)),
                "claimed": pc.claimed_at is not None,
                "character_name": pc.character_name,
                "player_name": pc.player_name,
                "portrait_url": pc.portrait_url,
                "character_class": getattr(pc.character_class, "value", str(pc.character_class)),
            }
            for pc in pcs
        ),
        key=lambda r: r["character_name"],
    )


def claim_character(db: Session, pc_id: uuid.UUID) -> None:
    """Mark a character as in a player's hands, so the join list stops opening it (Plan 139).

    Safe to repeat: the first time stands.

    Args:
        db: Active database session.
        pc_id: UUID of the player character (the caller holds its link).

    Raises:
        ValueError: If the character does not exist.
    """
    pc = _get_pc_or_raise(db, pc_id)
    if pc.claimed_at is None:
        pc.claimed_at = datetime.now(UTC)
        db.add(pc)
        db.commit()


def list_party(db: Session, pc_id: uuid.UUID) -> list[dict[str, str]]:
    """Names + ids of the PC's campaign-mates (Plan 51 pooling dropdown).

    Names only — no stats, no purses; the capability is the caller's own
    pc id.

    Args:
        db: Active database session.
        pc_id: UUID of the requesting PC.

    Returns:
        [{"id", "character_name"}] for every other PC in the campaign.
    """
    pc = _get_pc_or_raise(db, pc_id)
    return [
        {"id": str(other.id), "character_name": other.character_name}
        for other in CharacterRepo.list_by_campaign(db, pc.campaign_id)
        if other.id != pc.id
    ]


def give_coin(db: Session, pc_id: uuid.UUID, to_pc_id: uuid.UUID, amount_gp: float):
    """Pass coin to a party member (Plan 51 pooling).

    Copper-exact both sides; both purses re-denominated gp/sp/cp; both
    sheets refresh over SSE. This is how the party pools for a big buy:
    everyone gives to the designated buyer, the buyer buys.

    Args:
        db: Active database session.
        pc_id: UUID of the giving PC.
        to_pc_id: UUID of the receiving PC (same campaign).
        amount_gp: Amount in gold (fractions allowed: 0.5 = 5 sp).

    Returns:
        A TransferReceipt with the sender's new purse.

    Raises:
        ValueError: Bad amount, self-transfer, or insufficient coin.
        PermissionError: If the recipient is in a different campaign.
    """
    from domain.character import PlayerCharacterUpdate
    from domain.shop import TransferReceipt
    from integrations.event_bus import publish_pc_updated
    from services.shop_service import _purse_copper, _redenominate

    if amount_gp <= 0:
        raise ValueError("Give at least a copper.")
    pc = _get_pc_or_raise(db, pc_id)
    if to_pc_id == pc_id:
        raise ValueError("You already have that coin.")
    to_pc = CharacterRepo.get_by_id(db, to_pc_id)
    if to_pc is None or to_pc.campaign_id != pc.campaign_id:
        raise PermissionError("You can only share coin with your own party.")

    amount_cp = round(amount_gp * 100)
    purse_cp = _purse_copper(pc)
    if purse_cp < amount_cp:
        short = (amount_cp - purse_cp) / 100
        raise ValueError(f"Not enough coin — you're {short:g} gp short.")

    CharacterRepo.update(db, pc, PlayerCharacterUpdate(**_redenominate(purse_cp - amount_cp)))
    CharacterRepo.update(
        db, to_pc, PlayerCharacterUpdate(**_redenominate(_purse_copper(to_pc) + amount_cp))
    )
    publish_pc_updated(pc.id, pc.campaign_id)
    publish_pc_updated(
        to_pc.id, to_pc.campaign_id, notice=f"{pc.character_name} gave you {amount_gp:g} gp."
    )

    refreshed = _get_pc_or_raise(db, pc_id)
    return TransferReceipt(
        to_name=to_pc.character_name,
        amount_gp=amount_gp,
        pp=refreshed.pp,
        gp=refreshed.gp,
        ep=refreshed.ep,
        sp=refreshed.sp,
        cp=refreshed.cp,
    )


# ---------------------------------------------------------------------------
# Plan 52 — use consumables from the pack (heal yourself or a friend)
# ---------------------------------------------------------------------------

# Known consumable effects, matched by lowercase substring, FIRST match wins
# (order matters: "greater healing" before "healing"). Anything not listed is
# refused — the DM adjudicates odd items at the table (fail closed).
_CONSUMABLE_EFFECTS: list[tuple[str, dict[str, Any]]] = [
    ("potion of supreme healing", {"kind": "heal", "dice": (10, 4, 20)}),
    ("potion of superior healing", {"kind": "heal", "dice": (8, 4, 8)}),
    ("potion of greater healing", {"kind": "heal", "dice": (4, 4, 4)}),
    ("potion of healing", {"kind": "heal", "dice": (2, 4, 2)}),
    ("cask of comfort", {"kind": "heal", "dice": (2, 4, 2)}),
    ("honeycake", {"kind": "heal", "dice": (0, 0, 1)}),
    ("plum jam", {"kind": "temp_hp", "dice": (1, 4, 0)}),
    ("morning bun", {"kind": "exhaustion", "dice": (0, 0, 1)}),
    ("hearthfire cordial", {"kind": "exhaustion", "dice": (0, 0, 1)}),
]


def _consumable_effect(name: str) -> Optional[dict[str, Any]]:
    """Look up the table effect for an item name, or None if unknown."""
    lname = name.lower()
    for needle, effect in _CONSUMABLE_EFFECTS:
        if needle in lname:
            return effect
    return None


def use_item(
    db: Session,
    pc_id: uuid.UUID,
    character_item_id: uuid.UUID,
    target_pc_id: Optional[uuid.UUID] = None,
) -> dict[str, Any]:
    """Use one unit of a consumable on yourself or a party member (Plan 52).

    Rolls the effect server-side, applies it to the target (healing clamps
    at max HP; temp HP takes the higher value per 5e; exhaustion drops one
    level), consumes one unit, and publishes SSE for both sheets.

    Args:
        db: Active database session.
        pc_id: UUID of the acting PC (owns the item).
        character_item_id: UUID of the inventory row being used.
        target_pc_id: Optional target PC (defaults to self; same campaign).

    Returns:
        Receipt dict: item/target names, roll detail, amount, target HP.

    Raises:
        ValueError: Unknown row/item, empty row, or an item the table
            doesn't know how to resolve.
        PermissionError: Row belongs to another PC, or target is outside
            the campaign.
    """
    import random

    from db.repos.character_item_repo import CharacterItemRepo
    from db.repos.character_repo import CharacterRepo
    from db.repos.item_repo import ItemRepo
    from domain.character import CharacterItemUpdate, PlayerCharacterUpdate
    from integrations.event_bus import publish_pc_updated

    pc = _get_pc_or_raise(db, pc_id)
    row = CharacterItemRepo.get_by_id(db, character_item_id)
    if row is None:
        raise ValueError(f"Inventory row {character_item_id} not found.")
    if row.character_id != pc_id:
        raise PermissionError("That item belongs to a different character.")
    item = ItemRepo.get_by_id(db, row.item_id)
    if item is None:
        raise ValueError(f"Item {row.item_id} not found.")

    target = pc if target_pc_id in (None, pc_id) else CharacterRepo.get_by_id(db, target_pc_id)
    if target is None or target.campaign_id != pc.campaign_id:
        raise PermissionError("You can only use items on your own party.")

    effect = _consumable_effect(item.name)
    if effect is None:
        raise ValueError(
            f"{item.name} isn't something you can just quaff — ask the DM to resolve it."
        )

    n, die, flat = effect["dice"]
    rolls = [random.randint(1, die) for _ in range(n)]
    amount = sum(rolls) + flat
    roll_detail = (
        f"{n}d{die}{'+' + str(flat) if flat else ''} → {'+'.join(map(str, rolls))}"
        f"{'+' + str(flat) if flat else ''} = {amount}"
        if n
        else str(amount)
    )

    dm = _dm_email_for(db, pc_id)
    kind = effect["kind"]
    if kind == "heal":
        character_service.apply_healing(db, target.id, amount, dm)
    elif kind == "temp_hp":
        # 5e RAW: temp HP doesn't stack — keep the higher value.
        new_temp = max(target.temp_hp or 0, amount)
        CharacterRepo.update(db, target, PlayerCharacterUpdate(temp_hp=new_temp))
    elif kind == "exhaustion":
        new_ex = max(0, (target.exhaustion or 0) - amount)
        CharacterRepo.update(db, target, PlayerCharacterUpdate(exhaustion=new_ex))

    # One unit leaves the pack.
    if row.quantity > 1:
        updated = CharacterItemRepo.update(db, row, CharacterItemUpdate(quantity=row.quantity - 1))
        left = updated.quantity
    else:
        CharacterItemRepo.delete(db, row)
        left = 0

    publish_pc_updated(pc.id, pc.campaign_id, kind="pc.inventory.updated")
    publish_pc_updated(
        target.id,
        target.campaign_id,
        notice=f"{pc.character_name} used {item.name} on you." if target.id != pc.id else None,
    )
    refreshed = _get_pc_or_raise(db, target.id)
    return {
        "item_name": item.name,
        "target_name": refreshed.character_name,
        "effect": kind,
        "roll": roll_detail,
        "amount": amount,
        "target_hp_current": refreshed.hp_current,
        "target_hp_max": refreshed.hp_max,
        "target_temp_hp": refreshed.temp_hp,
        "target_exhaustion": refreshed.exhaustion,
        "quantity_left": left,
    }


def check_join_code(db: Session, campaign_id: uuid.UUID, code: str | None) -> None:
    """Fail closed when a campaign requires a join code and it wasn't given (Plan 83).

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.
        code: The code the player typed (or carried in the link), if any.

    Raises:
        ValueError: If the campaign doesn't exist.
        PermissionError: ``join_code_required`` when the code is missing or wrong.
    """
    campaign = CampaignRepo.get_by_id(db, campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign {campaign_id} not found.")
    wanted = (getattr(campaign, "join_code", None) or "").strip().lower()
    given = (code or "").strip().lower()
    if wanted and not hmac.compare_digest(given.encode(), wanted.encode()):
        raise PermissionError("join_code_required")


def move_own_token(
    db: Session, pc_id: uuid.UUID, session_id: uuid.UUID, x: float, y: float
) -> dict[str, Any]:
    """A player moves their own token on the table (Plan 83; turn rule, Plan 149).

    Only the token whose ``ref_id`` is this PC may move, and only on a table in
    the PC's own campaign. While a fight is running it moves on its own turn
    and no other; between fights it moves freely. The DM's board and the
    projector re-pull on the ``table.updated`` event exactly as they do for a
    DM move.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.
        session_id: The session whose table the player is looking at.
        x: New x in image pixels.
        y: New y in image pixels.

    Returns:
        ``{"id", "x", "y"}`` of the moved token.

    Raises:
        PermissionError: If the session isn't in the PC's campaign, or a fight
            is running and it is not this PC's turn.
        ValueError: If the PC is unknown, the table is unset, or the PC has no token.
    """
    from db.repos.adventure_repo import AdventureRepo
    from db.repos.session_repo import SessionRepo
    from services import table_service

    pc = _get_pc_or_raise(db, pc_id)
    game_session = SessionRepo.get_by_id(db, session_id)
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id) if game_session else None
    if adventure is None or adventure.campaign_id != pc.campaign_id:
        raise PermissionError("That table isn't in your campaign.")
    if table_service.fight_running(db, session_id):
        if table_service.acting_pc_id(db, session_id) != pc.id:
            raise PermissionError("It isn't your turn yet.")
    return table_service.place_pc_token(db, session_id, pc.id, x, y)


def change_floor(
    db: Session, pc_id: uuid.UUID, session_id: uuid.UUID, floor_id: uuid.UUID
) -> dict[str, Any]:
    """A player takes the party to another floor of the map that is showing (Plan 149).

    Any character at the table may lead the way, on a table in their own
    campaign. The rest is the table's rule (``table_service.party_to_floor``):
    floors the DM has not hidden, and never during a fight.

    Args:
        db: Active database session.
        pc_id: UUID of the player character.
        session_id: The session whose table the player is looking at.
        floor_id: The floor to go to.

    Returns:
        ``{"floor_id", "moved"}``.

    Raises:
        PermissionError: If the session isn't in the PC's campaign, or a fight is running.
        ValueError: If the PC is unknown or the floor can't be reached.
    """
    from db.repos.adventure_repo import AdventureRepo
    from db.repos.session_repo import SessionRepo
    from services import table_service

    pc = _get_pc_or_raise(db, pc_id)
    game_session = SessionRepo.get_by_id(db, session_id)
    adventure = AdventureRepo.get_by_id(db, game_session.adventure_id) if game_session else None
    if adventure is None or adventure.campaign_id != pc.campaign_id:
        raise PermissionError("That table isn't in your campaign.")
    return table_service.party_to_floor(db, session_id, floor_id)


def party_for_arena(db: Session, pc_id: uuid.UUID) -> list[dict[str, Any]]:
    """The campaign's characters, for the arena's opponent picker (Plan 101).

    Player-facing, so it carries only what a picker needs — no sheets, no
    secrets. Everyone at a table already knows who the other characters are.

    Args:
        db: Active database session.
        pc_id: UUID of the player character whose link opened the arena.

    Returns:
        One dict per character, ordered by name.

    Raises:
        ValueError: If the character does not exist.
    """
    pc = _get_pc_or_raise(db, pc_id)
    rows = CharacterRepo.list_by_campaign(db, pc.campaign_id)
    return [
        {
            "id": str(row.id),
            "character_name": row.character_name,
            "player_name": row.player_name,
            "character_class": getattr(row.character_class, "value", str(row.character_class)),
            "subclass": row.subclass,
            "level": row.level,
            "hp_max": row.hp_max,
            "ac": row.ac,
            "portrait_url": row.portrait_url,
            "figure_url": row.figure_url,
        }
        for row in sorted(rows, key=lambda r: r.character_name)
    ]


# ---------------------------------------------------------------------------
# Plan 122 — the companion phone: turn kit, casting, preparing, private notes
# ---------------------------------------------------------------------------

# Classes that change prepared spells day to day (after a Long Rest), 2024 PHB.
_DAILY_PREPARERS = {"Cleric", "Druid", "Paladin", "Ranger", "Wizard"}
# Plan 131 — the 2014 rules: the prepared casters (a Ranger learns spells, like a Bard).
_DAILY_PREPARERS_2014 = {"Cleric", "Druid", "Paladin", "Wizard"}


def _daily_preparers(ruleset: Any) -> set[str]:
    """The classes that change their prepared spells after a Long Rest, per edition."""
    from integrations.dnd_rules import rulesets

    return _DAILY_PREPARERS_2014 if rulesets.is_2014(ruleset) else _DAILY_PREPARERS


def _always_prepared(db: Session, pc: PlayerCharacter, cls: str) -> set[str]:
    """Casefolded spells a PC always has prepared (domain, oath, circle spells), either edition.

    Plan 134: 2024 PCs too (the 2024 tables have the same ``always_prepared``), so a 2024 Life
    Cleric's domain spells stop counting against the daily number (TD-131j's phone half).

    Plan 133: a homebrew subclass's own always-prepared spells (up to the PC's level) count
    instead of any SRD subclass its name happens to resemble.
    """
    from integrations.dnd_rules import rulesets
    from services import homebrew_service

    campaign = CampaignRepo.get_by_id(db, pc.campaign_id)
    homebrew = (
        homebrew_service.subclass_for(db, campaign, cls, pc.subclass)
        if campaign and pc.subclass
        else None
    )
    if homebrew is not None:
        return {
            name.casefold()
            for level, names in (homebrew.always_prepared or {}).items()
            if int(level) <= pc.level
            for name in names
        }

    rules = rulesets.levelup(pc.ruleset)
    spec = rules.CHOICE_KINDS.get("land") or {}
    prefix = f"{spec.get('record') or spec.get('label') or 'Land'}: ".casefold()
    picked = next(
        (f[len(prefix) :].strip() for f in (pc.feats or []) if f.casefold().startswith(prefix)),
        None,
    )
    land = next(
        (k for k in rules.LAND_SPELLS if picked and k.casefold() == picked.casefold()), None
    )
    # The SRD subclass however the sheet spells it ("Life" is the Life Domain).
    text = (pc.subclass or "").strip().casefold()
    keys = list(rules.ALWAYS_PREPARED_SUBCLASS) + ["Circle of the Land"]
    sub = next((k for k in keys if k.casefold() == text), None) or next(
        (k for k in keys if text and (k.casefold() in text or text in k.casefold())), pc.subclass
    )
    return {n.casefold() for n, _src in rules.always_prepared(cls, pc.level, sub, land)}


def _pc_or_lookup(db: Session, pc_id: uuid.UUID) -> PlayerCharacter:
    """The PC, or LookupError (a missing link is a 404, not a rules problem)."""
    pc = CharacterRepo.get_by_id(db, pc_id)
    if pc is None:
        raise LookupError("Character not found.")
    return pc


def _own_spell(db: Session, pc: PlayerCharacter, character_spell_id: uuid.UUID):
    """The PC's spell-list row and its spell, or LookupError."""
    from db.repos.character_spell_repo import CharacterSpellRepo
    from db.repos.spell_repo import SpellRepo

    row = CharacterSpellRepo.get_by_id(db, character_spell_id)
    if row is None or row.character_id != pc.id:
        raise LookupError("That spell isn't on this character's sheet.")
    spell = SpellRepo.get_by_id(db, row.spell_id)
    if spell is None:
        raise LookupError("That spell is missing from the catalog.")
    return row, spell


def turn_kit(db: Session, pc_id: uuid.UUID):
    """What this character can do on a turn, grouped by cost, with coach tips (Plan 122).

    Args:
        db: Active database session.
        pc_id: UUID of the PC (capability URL).

    Returns:
        A ``TurnKit``. Plan 135: with the PC's natural weapons (homebrew race) and the
        power-attack toggles of its homebrew feats (``attack_service.add_to_turn_kit``).

    Raises:
        LookupError: If the PC does not exist.
    """
    from services import arena_service, attack_service

    pc = _pc_or_lookup(db, pc_id)
    kit = arena_service.turn_kit(db, pc, _dm_email_for(db, pc_id))
    return attack_service.add_to_turn_kit(db, pc, kit)


def _castable(
    db: Session,
    pc: PlayerCharacter,
    character_spell_id: uuid.UUID,
    slot_level: Optional[int],
    ritual: bool,
):
    """The spell and the slot level a cast would spend (None for a cantrip or a ritual).

    Raises:
        LookupError: A spell that isn't on this sheet.
        ValueError: Not prepared, not a ritual, or a slot below the spell's level.
    """
    row, spell = _own_spell(db, pc, character_spell_id)
    if spell.level > 0 and ritual:
        if not spell.is_ritual:
            raise ValueError(f"{spell.name} isn't a ritual.")
        return spell, None
    if spell.level == 0:
        return spell, None
    if not row.prepared:
        raise ValueError(f"Prepare {spell.name} before you cast it.")
    used = slot_level or spell.level
    if used < spell.level:
        raise ValueError(f"{spell.name} needs a slot of level {spell.level} or higher.")
    return spell, used


def check_cast(
    db: Session,
    pc_id: uuid.UUID,
    character_spell_id: uuid.UUID,
    slot_level: Optional[int] = None,
    ritual: bool = False,
) -> dict[str, Any]:
    """What casting one of the PC's spells would spend, without spending it (Plan 161).

    The same rules as ``cast_spell``, read-only: a turn call is checked with this when the
    player sends it, and the slot is spent only when the DM allows it.

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        character_spell_id: The PC's spell-list row.
        slot_level: Slot to spend; defaults to the spell's level.
        ritual: Cast as a ritual (no slot; the spell must be a ritual).

    Returns:
        ``{"spell", "slot_level", "left", "concentration"}``: ``slot_level`` is None when no
        slot is spent, and ``left`` is how many slots of that level remain now.

    Raises:
        LookupError: Unknown PC or a spell that isn't on this sheet.
        ValueError: Not prepared, not a ritual, or a slot below the spell's level.
        NoSpellSlotError: No slot of that level left.
    """
    from domain.character import NoSpellSlotError

    pc = _pc_or_lookup(db, pc_id)
    spell, used = _castable(db, pc, character_spell_id, slot_level, ritual)
    left: Optional[int] = None
    if used is not None:
        state = spellcasting_service.slot_state(db, pc.id, _dm_email_for(db, pc_id))
        level = state.levels.get(str(used))
        left = level.remaining if level is not None else 0
        if left <= 0:
            raise NoSpellSlotError(f"{pc.character_name} has no level {used} slots remaining.")
    return {
        "spell": spell.name,
        "slot_level": used,
        "left": left,
        "concentration": bool(spell.is_concentration),
    }


def own_feature(db: Session, pc_id: uuid.UUID, character_feature_id: uuid.UUID):
    """One of the PC's own tracked features, with its name and uses (Plan 161).

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        character_feature_id: The PC-feature row.

    Returns:
        The hydrated ``CharacterFeatureRead``.

    Raises:
        ValueError: If the row is not this character's (SEC-006).
    """
    dm = _dm_email_for(db, pc_id)
    for row in feature_service.list_for_character(db, pc_id, dm):
        if row.id == character_feature_id:
            return row
    raise ValueError("That feature isn't on this character.")


def cast_spell(
    db: Session,
    pc_id: uuid.UUID,
    character_spell_id: uuid.UUID,
    slot_level: Optional[int] = None,
    ritual: bool = False,
) -> dict[str, Any]:
    """Cast one of the PC's spells from the phone: spend the slot, start concentration (Plan 122).

    Cantrips and rituals cost no slot. A leveled spell must be prepared and cast
    with a slot of its level or higher.

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        character_spell_id: The PC's spell-list row.
        slot_level: Slot to spend; defaults to the spell's level.
        ritual: Cast as a ritual (no slot; the spell must be a ritual).

    Returns:
        ``{"spell", "slot_level", "concentration", "heal_dice"}``. ``heal_dice`` is the
        heal to roll for a healing spell at the slot spent (``"2d8+3"``), else None.

    Raises:
        LookupError: Unknown PC or a spell that isn't on this sheet.
        ValueError: Not prepared, not a ritual, or a slot below the spell's level.
        NoSpellSlotError: No slot of that level left.
    """
    pc = _pc_or_lookup(db, pc_id)
    spell, used = _castable(db, pc, character_spell_id, slot_level, ritual)
    dm = _dm_email_for(db, pc_id)
    if used is not None:
        spellcasting_service.expend_slot(db, pc.id, used, dm)
    if spell.is_concentration:
        from domain.character import PlayerCharacterUpdate

        character_service.update_character(
            db, pc.id, dm, PlayerCharacterUpdate(concentration_on=spell.name[:120])
        )
    from services import arena_service

    # Plan 128 — a healing spell tells the phone what to roll ("4d8+3" for Cure Wounds at 2nd).
    heal = arena_service.heal_dice(pc, spell.name, spell.level, used)
    return {
        "spell": spell.name,
        "slot_level": used,
        "concentration": spell.is_concentration,
        "heal_dice": heal,
    }


def set_spell_prepared(
    db: Session, pc_id: uuid.UUID, character_spell_id: uuid.UUID, prepared: bool
) -> dict[str, Any]:
    """Prepare or unprepare one of the PC's spells from the phone (Plan 122).

    Only classes that change their list after a Long Rest; the class's
    prepared-spell count is the cap.

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        character_spell_id: The PC's spell-list row.
        prepared: The new state.

    Returns:
        ``{"id", "prepared", "count", "cap"}``.

    Raises:
        LookupError: Unknown PC or spell row.
        ValueError: A cantrip, a class that swaps on level-up only, or the cap is reached.
    """
    from db.repos.character_spell_repo import CharacterSpellRepo
    from db.repos.spell_repo import SpellRepo
    from integrations.dnd_rules import rulesets

    pc = _pc_or_lookup(db, pc_id)
    row, spell = _own_spell(db, pc, character_spell_id)
    if spell.level == 0:
        raise ValueError("Cantrips are always ready; there's nothing to prepare.")
    cls = str(getattr(pc.character_class, "value", pc.character_class)).title()
    if cls not in _daily_preparers(pc.ruleset):
        raise ValueError(f"A {cls} changes spells when they level up, not after a rest.")
    srd = rulesets.options(pc.ruleset)
    # Plan 131 — the 2014 number is the ability modifier + level (Paladin: half), and domain,
    # oath and circle spells are always prepared without counting against it.
    # Plan 134 — in 2024 too: always-prepared spells never count against the daily number.
    free = _always_prepared(db, pc, cls)
    if rulesets.is_2014(pc.ruleset):
        sc = srd.CLASSES[cls]["spellcasting"]
        ability_mod = (int(getattr(pc, f"score_{sc['ability'].lower()}")) - 10) // 2
        cap = srd.spells_prepared(cls, pc.level, ability_mod)
    else:
        cap = srd.spells_prepared(cls, pc.level)
    leveled = []
    for r in CharacterSpellRepo.list_for_character(db, pc.id):
        s = SpellRepo.get_by_id(db, r.spell_id)
        if s is not None and s.level > 0 and r.prepared and s.name.casefold() not in free:
            leveled.append(r.id)
    counts = spell.name.casefold() not in free
    if counts and prepared and not row.prepared and len(leveled) >= cap:
        raise ValueError(f"You can have {cap} spells prepared. Unprepare one first.")
    was = bool(row.prepared)
    spellcasting_service.set_prepared(db, row.id, prepared, _dm_email_for(db, pc_id))
    count = len(leveled)
    if counts:
        count += (1 if prepared and not was else 0) - (1 if was and not prepared else 0)
    return {"id": str(row.id), "prepared": prepared, "count": count, "cap": cap}


def set_player_notes(db: Session, pc_id: uuid.UUID, text: str) -> dict[str, Any]:
    """Save the player's notes on this character (Plan 122).

    The DM's screens don't show them, but they live on the character, so anyone
    holding the player link can read them; the phone says so (Plan 128).

    Args:
        db: Active database session.
        pc_id: UUID of the PC.
        text: The notes (already length-checked by the request body).

    Returns:
        ``{"player_notes": text}``.

    Raises:
        LookupError: If the PC does not exist.
    """
    pc = _pc_or_lookup(db, pc_id)
    pc.player_notes = text.strip() or None
    db.add(pc)
    db.commit()
    return {"player_notes": pc.player_notes or ""}


def send_feedback(db: Session, pc_id: uuid.UUID, payload: Any) -> tuple[Any, str]:
    """Store a note a player sent from their phone (Plan 128).

    Players have no account, so the note is filed under the character (see
    ``beta_service.submit_player_feedback``).

    Args:
        db: Active database session.
        pc_id: UUID of the PC (capability URL).
        payload: A ``FeedbackCreate`` (kind, text, page, viewport).

    Returns:
        ``(note, sender)``: the stored ``Feedback`` and a name for the feedback ping.

    Raises:
        LookupError: If the PC does not exist.
    """
    from services import beta_service

    pc = _pc_or_lookup(db, pc_id)
    note = beta_service.submit_player_feedback(db, pc.id, pc.character_name, payload)
    return note, f"{pc.character_name}'s player"
