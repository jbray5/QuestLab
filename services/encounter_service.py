"""Encounter service — business logic and authorization for Encounter operations.

Rules enforced here:
- A DM must own the parent campaign (via adventure) to manage encounters.
- monster_roster entries must have monster_id (UUID) and count >= 1.
- XP budget and difficulty are auto-calculated from the monster roster
  when pc_levels are provided; otherwise stored as-is.
- At most 20 encounters per adventure.
"""

import uuid
from typing import Any, Optional

from sqlmodel import Session

from db.repos.adventure_repo import AdventureRepo
from db.repos.campaign_repo import CampaignRepo
from db.repos.encounter_repo import EncounterRepo
from db.repos.monster_repo import MonsterRepo
from domain.encounter import Encounter, EncounterCreate, EncounterUpdate
from domain.enums import EncounterDifficulty
from domain.monster import (
    MonsterStatBlock,
    MonsterStatBlockCreate,
    MonsterStatBlockRead,
    MonsterStatBlockUpdate,
)
from integrations.dnd_rules import rulesets
from integrations.dnd_rules.encounter_math import calculate_difficulty, cr_to_xp
from services.auth_service import can_edit_catalog, catalog_visible, require_catalog_editor

MAX_ENCOUNTERS_PER_ADVENTURE = 20


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _assert_adventure_owner(session: Session, adventure_id: uuid.UUID, dm_email: str) -> None:
    """Verify the DM owns the campaign that contains this adventure.

    Args:
        session: Active database session.
        adventure_id: UUID of the adventure to verify.
        dm_email: Email of the requesting DM.

    Raises:
        ValueError: If the adventure or its campaign does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    adventure = AdventureRepo.get_by_id(session, adventure_id)
    if adventure is None:
        raise ValueError(f"Adventure {adventure_id} not found.")
    campaign = CampaignRepo.get_by_id(session, adventure.campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign for adventure {adventure_id} not found.")
    if campaign.dm_email != dm_email.strip().lower():
        raise PermissionError("You do not have permission to access this adventure's encounters.")


def _assert_encounter_owner(session: Session, encounter: Encounter, dm_email: str) -> None:
    """Verify the DM owns the encounter's parent adventure.

    Args:
        session: Active database session.
        encounter: Encounter ORM object.
        dm_email: Email of the requesting DM.

    Raises:
        ValueError: If related records don't exist.
        PermissionError: If the DM does not own the campaign.
    """
    _assert_adventure_owner(session, encounter.adventure_id, dm_email)


def _campaign_ruleset(session: Session, adventure_id: uuid.UUID) -> str:
    """The rules ("2024" or "2014") of the campaign this adventure belongs to (Plan 131).

    Args:
        session: Active database session.
        adventure_id: UUID of the adventure.

    Returns:
        The campaign's ruleset; "2024" if the adventure or campaign is missing.
    """
    adventure = AdventureRepo.get_by_id(session, adventure_id)
    campaign = CampaignRepo.get_by_id(session, adventure.campaign_id) if adventure else None
    return rulesets.normalize(getattr(campaign, "ruleset", None))


def _compute_xp_and_difficulty(
    session: Session,
    monster_roster: list[dict[str, Any]],
    pc_levels: list[int],
    ruleset: str = rulesets.R2024,
) -> tuple[int, Optional[EncounterDifficulty]]:
    """Compute XP budget and difficulty from monster roster and PC levels.

    Args:
        session: Active database session.
        monster_roster: List of roster entries with 'monster_id' and 'count'.
        pc_levels: List of PC levels (1–20) for XP threshold calculation.
        ruleset: The campaign's rules. A 2014 budget is the adjusted XP (the
            monsters' XP times the monster-count multiplier, Plan 131).

    Returns:
        Tuple of (adjusted_xp, difficulty). Difficulty is None when there is
        nothing to compute it from — no party or no monsters — so the caller
        keeps the DM's own pick instead of a made-up "Low" (review 10/30).
    """
    if not pc_levels or not monster_roster:
        return 0, None

    monster_xp_values: list[int] = []
    for entry in monster_roster:
        mid_str = entry.get("monster_id")
        count = int(entry.get("count", 1))
        try:
            mid = uuid.UUID(str(mid_str))
        except (ValueError, TypeError):
            continue
        monster = MonsterRepo.get_by_id(session, mid)
        if monster is None:
            continue
        xp_each = monster.xp or cr_to_xp(monster.challenge_rating)
        monster_xp_values.extend([xp_each] * count)

    if not monster_xp_values:
        return 0, None

    result = calculate_difficulty(pc_levels, monster_xp_values, ruleset)
    return result.adjusted_xp, result.difficulty


def _hydrate_roster(session: Session, encounter: Encounter) -> Encounter:
    """Enrich monster roster entries with name, hp, ac, xp, cr from the DB.

    Entries that were saved with only ``monster_id`` and ``count`` are
    back-filled so that all consumers (frontend roster editor, initiative
    tracker, session HUD) receive complete data without a second round-trip.

    Args:
        session: Active database session.
        encounter: Encounter whose roster to hydrate (mutated in place).

    Returns:
        The same Encounter, with roster entries enriched.
    """
    roster = encounter.monster_roster
    if not roster:
        return encounter
    hydrated: list[dict[str, Any]] = []
    for entry in roster:
        mid_str = entry.get("monster_id")
        count = int(entry.get("count", 1))
        # If name is already present, keep existing data
        if entry.get("name"):
            hydrated.append(entry)
            continue
        try:
            mid = uuid.UUID(str(mid_str))
        except (ValueError, TypeError):
            hydrated.append(entry)
            continue
        monster = MonsterRepo.get_by_id(session, mid)
        if monster is None:
            hydrated.append(entry)
            continue
        hydrated.append(
            {
                "monster_id": str(mid),
                "count": count,
                "name": monster.name,
                "xp": monster.xp or cr_to_xp(monster.challenge_rating),
                "cr": monster.challenge_rating,
                "hp": monster.hp_average,
                "ac": monster.ac,
            }
        )
    encounter.monster_roster = hydrated
    return encounter


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def list_encounters(session: Session, adventure_id: uuid.UUID, dm_email: str) -> list[Encounter]:
    """List all encounters in an adventure.

    Args:
        session: Active database session.
        adventure_id: UUID of the parent adventure.
        dm_email: Email of the requesting DM.

    Returns:
        List of Encounter ORM objects, ordered by name.

    Raises:
        ValueError: If the adventure or campaign does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    _assert_adventure_owner(session, adventure_id, dm_email)
    encounters = EncounterRepo.list_by_adventure(session, adventure_id)
    for enc in encounters:
        _hydrate_roster(session, enc)
    return encounters


def get_encounter(session: Session, encounter_id: uuid.UUID, dm_email: str) -> Encounter:
    """Fetch a single encounter by ID.

    Args:
        session: Active database session.
        encounter_id: UUID of the encounter.
        dm_email: Email of the requesting DM.

    Returns:
        Encounter ORM object.

    Raises:
        ValueError: If not found.
        PermissionError: If the DM does not own the parent campaign.
    """
    encounter = EncounterRepo.get_by_id(session, encounter_id)
    if encounter is None:
        raise ValueError(f"Encounter {encounter_id} not found.")
    _assert_encounter_owner(session, encounter, dm_email)
    return _hydrate_roster(session, encounter)


def create_encounter(
    session: Session,
    adventure_id: uuid.UUID,
    name: str,
    dm_email: str,
    description: Optional[str] = None,
    monster_roster: Optional[list[dict[str, Any]]] = None,
    terrain_notes: Optional[str] = None,
    read_aloud_text: Optional[str] = None,
    dm_notes: Optional[str] = None,
    reward_xp: int = 0,
    loot_table_id: Optional[uuid.UUID] = None,
    pc_levels: Optional[list[int]] = None,
    difficulty: EncounterDifficulty = EncounterDifficulty.MODERATE,
) -> Encounter:
    """Create a new encounter, auto-calculating XP budget and difficulty.

    Args:
        session: Active database session.
        adventure_id: UUID of the parent adventure.
        name: Encounter name (required).
        dm_email: Email of the owning DM.
        description: Optional free-text description.
        monster_roster: List of {monster_id, count} dicts.
        terrain_notes: Optional terrain description.
        read_aloud_text: Optional boxed text to read aloud.
        dm_notes: Optional private DM notes.
        reward_xp: XP to award players on completion.
        loot_table_id: Optional linked loot table UUID.
        pc_levels: PC levels for XP budget calculation.
        difficulty: The DM's starting difficulty. Kept until there is a party
            and a roster for the XP math to replace it with.

    Returns:
        Newly created Encounter ORM object.

    Raises:
        ValueError: If validation fails or encounter limit reached.
        PermissionError: If DM does not own the campaign.
    """
    name = name.strip()
    if not name:
        raise ValueError("Encounter name cannot be empty.")

    _assert_adventure_owner(session, adventure_id, dm_email)

    existing = EncounterRepo.list_by_adventure(session, adventure_id)
    if len(existing) >= MAX_ENCOUNTERS_PER_ADVENTURE:
        raise ValueError(
            f"Adventure already has {MAX_ENCOUNTERS_PER_ADVENTURE} encounters (maximum)."
        )

    roster = monster_roster or []
    levels = pc_levels or []
    xp_budget, computed = _compute_xp_and_difficulty(
        session, roster, levels, _campaign_ruleset(session, adventure_id)
    )

    payload = EncounterCreate(
        adventure_id=adventure_id,
        name=name,
        description=description,
        difficulty=computed or difficulty,
        xp_budget=xp_budget,
        monster_roster=roster,
        terrain_notes=terrain_notes,
        read_aloud_text=read_aloud_text,
        dm_notes=dm_notes,
        reward_xp=reward_xp,
        loot_table_id=loot_table_id,
    )
    return _hydrate_roster(session, EncounterRepo.create(session, payload))


def update_encounter(
    session: Session,
    encounter_id: uuid.UUID,
    dm_email: str,
    update: EncounterUpdate,
    pc_levels: Optional[list[int]] = None,
) -> Encounter:
    """Partially update an encounter, recalculating XP if roster or pc_levels changed.

    Args:
        session: Active database session.
        encounter_id: UUID of the encounter to update.
        dm_email: Email of the requesting DM.
        update: Partial update payload.
        pc_levels: Optional PC levels to recalculate difficulty.

    Returns:
        Updated Encounter ORM object.

    Raises:
        ValueError: If not found.
        PermissionError: If DM does not own the campaign.
    """
    encounter = EncounterRepo.get_by_id(session, encounter_id)
    if encounter is None:
        raise ValueError(f"Encounter {encounter_id} not found.")
    _assert_encounter_owner(session, encounter, dm_email)

    patch = update.model_dump(exclude_unset=True)

    # pc_levels may come from caller or from body (EncounterUpdate.pc_levels).
    effective_levels = pc_levels or patch.get("pc_levels") or []

    # If roster or pc_levels supplied, recalculate budget
    new_roster = patch.get("monster_roster", encounter.monster_roster or [])
    if effective_levels and ("xp_budget" not in patch or "monster_roster" in patch):
        xp_budget, difficulty = _compute_xp_and_difficulty(
            session,
            new_roster,
            effective_levels,
            _campaign_ruleset(session, encounter.adventure_id),
        )
        patch["xp_budget"] = xp_budget
        if difficulty is not None:
            patch["difficulty"] = difficulty

    # Apply via a fresh EncounterUpdate with the merged patch
    merged = EncounterUpdate(**patch)
    return _hydrate_roster(session, EncounterRepo.update(session, encounter, merged))


# ---------------------------------------------------------------------------
# Plan 00031 — Dynamic encounter builder helpers
# ---------------------------------------------------------------------------


def _resolve_party_levels(session: Session, adventure_id: uuid.UUID) -> list[int]:
    """Return the level of every PC in the adventure's parent campaign.

    Used by the encounter builder's live difficulty meter — the DM
    doesn't have to enter party size or levels because we can pull them
    from the campaign's character roster.

    Args:
        session: Active database session.
        adventure_id: UUID of the adventure.

    Returns:
        List of integer levels (one per PC). Empty if the campaign has
        no PCs yet.
    """
    from db.repos.character_repo import CharacterRepo

    adventure = AdventureRepo.get_by_id(session, adventure_id)
    if adventure is None:
        raise ValueError(f"Adventure {adventure_id} not found.")
    chars = CharacterRepo.list_by_campaign(session, adventure.campaign_id)
    return [int(c.level) for c in chars]


def preview_difficulty(
    session: Session,
    adventure_id: uuid.UUID,
    roster: list[dict[str, Any]],
    dm_email: str,
) -> dict[str, Any]:
    """Compute the difficulty of a hypothetical monster roster (Plan 00031).

    Does not persist anything — used by the live difficulty meter while
    the DM is editing an encounter. Resolves the party from the
    adventure's campaign characters.

    Args:
        session: Active database session.
        adventure_id: UUID of the adventure.
        roster: List of ``{"monster_id": str, "count": int}`` dicts.
        dm_email: Email of the requesting DM.

    Returns:
        Dict with: ``party_levels``, ``raw_xp``, ``adjusted_xp`` (back-
        compat alias of raw under 2024), ``multiplier`` (always 1.0 in
        2024), ``low_threshold``, ``moderate_threshold``,
        ``high_threshold``, ``deadly_threshold`` (informal 1.5× High),
        ``difficulty``, plus (Plan 131) ``ruleset`` and ``difficulty_label``
        (the band in the edition's words). In a 2014 campaign the four
        thresholds are Easy / Medium / Hard / Deadly, ``adjusted_xp`` is raw
        XP times ``multiplier``, and the label can be "Trivial".

    Raises:
        ValueError: If the adventure is missing.
        PermissionError: If the DM does not own the campaign.
    """
    _assert_adventure_owner(session, adventure_id, dm_email)
    levels = _resolve_party_levels(session, adventure_id)
    ruleset = _campaign_ruleset(session, adventure_id)

    # Expand the roster into individual XP values (count-aware).
    xp_values: list[int] = []
    for entry in roster:
        monster_id = entry.get("monster_id")
        count = int(entry.get("count", 0) or 0)
        if not monster_id or count <= 0:
            continue
        try:
            mid = uuid.UUID(str(monster_id))
        except (ValueError, TypeError):
            continue
        monster = MonsterRepo.get_by_id(session, mid)
        if monster is None:
            continue
        xp = cr_to_xp(monster.challenge_rating)
        xp_values.extend([xp] * count)

    if not levels:
        return {
            "party_levels": [],
            "raw_xp": sum(xp_values),
            "adjusted_xp": sum(xp_values),  # 2024: = raw (back-compat field)
            "multiplier": 1.0,  # 2024: no multiplier (back-compat field)
            "low_threshold": 0,
            "moderate_threshold": 0,
            "high_threshold": 0,
            "deadly_threshold": 0,
            "difficulty": None,
            "ruleset": ruleset,
            "difficulty_label": None,
        }

    result = calculate_difficulty(levels, xp_values, ruleset)
    return {
        "party_levels": levels,
        "raw_xp": result.raw_xp,
        "adjusted_xp": result.adjusted_xp,  # 2024: = raw
        "multiplier": result.multiplier,  # 2024: 1.0
        "low_threshold": result.low_threshold,
        "moderate_threshold": result.moderate_threshold,
        "high_threshold": result.high_threshold,
        "deadly_threshold": result.deadly_threshold,
        "difficulty": result.difficulty.value,
        "ruleset": ruleset,
        "difficulty_label": result.label,
    }


def delete_encounter(session: Session, encounter_id: uuid.UUID, dm_email: str) -> bool:
    """Delete an encounter.

    Args:
        session: Active database session.
        encounter_id: UUID of the encounter to delete.
        dm_email: Email of the requesting DM.

    Returns:
        True if deleted.

    Raises:
        ValueError: If not found.
        PermissionError: If DM does not own the campaign.
    """
    encounter = EncounterRepo.get_by_id(session, encounter_id)
    if encounter is None:
        raise ValueError(f"Encounter {encounter_id} not found.")
    _assert_encounter_owner(session, encounter, dm_email)
    return EncounterRepo.delete(session, encounter)


def list_monsters(
    session: Session,
    search: Optional[str] = None,
    is_custom: Optional[bool] = None,
    viewer: Optional[str] = None,
) -> list:
    """List all available monsters, optionally filtered.

    Args:
        session: Active database session.
        search: Optional name substring filter (case-insensitive).
        is_custom: If True, return only custom monsters.
        viewer: The listing DM: the SRD plus their own homebrew (SEC-003).
            None lists everything (internal callers).

    Returns:
        List of MonsterStatBlock ORM objects.
    """
    monsters = [
        m
        for m in MonsterRepo.list_all(session, is_custom=is_custom)
        if catalog_visible(monster_owner(m), viewer)
    ]
    if search:
        q = search.strip().lower()
        monsters = [m for m in monsters if q in m.name.lower()]
    return monsters


def count_monsters(session: Session) -> int:
    """Return the total number of monster stat blocks in the database.

    Args:
        session: Active database session.

    Returns:
        Integer count of monsters.
    """
    return MonsterRepo.count(session)


def delete_all_monsters(session: Session) -> int:
    """Delete all monster stat blocks.

    Args:
        session: Active database session.

    Returns:
        Number of monsters deleted.
    """
    return MonsterRepo.delete_all(session)


def create_custom_monster(
    session: Session, payload: MonsterStatBlockCreate, dm_email: str
) -> MonsterStatBlock:
    """Create a custom (non-SRD) monster stat block (Plan 59 / P1.5).

    Args:
        session: Active database session.
        payload: Validated stat block payload.
        dm_email: Email of the creating DM (stamped on the row).

    Returns:
        The created MonsterStatBlock, flagged is_custom.
    """
    row = MonsterRepo.create(session, payload)
    row.is_custom = True
    row.created_by_email = dm_email
    # Plan 132 — a copy of an SRD block is the DM's own now, not the SRD's.
    if not (row.source or "").strip() or row.source.strip().upper() == "SRD":
        row.source = "Homebrew"
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


def get_monster(session: Session, monster_id: uuid.UUID) -> MonsterStatBlock:
    """Fetch a single monster by ID.

    Args:
        session: Active database session.
        monster_id: UUID of the monster.

    Returns:
        MonsterStatBlock ORM object.

    Raises:
        ValueError: If monster not found.
    """
    monster = MonsterRepo.get_by_id(session, monster_id)
    if monster is None:
        raise ValueError(f"Monster {monster_id} not found.")
    return monster


def monster_read(monster: MonsterStatBlock, viewer: str) -> MonsterStatBlockRead:
    """A monster as one DM may read it (Plan 153).

    The run note is the author's own plan for the creature: it goes only to
    someone who may edit the row.

    Args:
        monster: The stat block.
        viewer: The DM reading it.

    Returns:
        The read model, with the run note blanked for anyone else.
    """
    read = MonsterStatBlockRead.model_validate(monster)
    if not can_edit_catalog(monster_owner(monster), viewer):
        read.run_note = None
    return read


class MonsterInUseError(ValueError):
    """Plan 132 — a monster still in an encounter or linked to an NPC can't be deleted."""


def monster_owner(monster: MonsterStatBlock) -> Optional[str]:
    """The DM who owns a monster row: its author for homebrew, None for the SRD (SEC-003).

    Args:
        monster: The stat block.

    Returns:
        The owner's email, or None for a shared row.
    """
    return monster.created_by_email if monster.is_custom else None


def update_monster(
    session: Session,
    monster_id: uuid.UUID,
    update: MonsterStatBlockUpdate,
    dm_email: str,
) -> MonsterStatBlock:
    """Partially update a monster stat block the DM may edit (SEC-003).

    Args:
        session: Active database session.
        monster_id: UUID of the monster.
        update: Partial update payload.
        dm_email: The requesting DM.

    Returns:
        Updated MonsterStatBlock ORM object.

    Raises:
        ValueError: If monster not found.
        PermissionError: If it is an SRD row (non-admin) or another DM's homebrew.
    """
    monster = MonsterRepo.get_by_id(session, monster_id)
    if monster is None:
        raise ValueError(f"Monster {monster_id} not found.")
    require_catalog_editor(monster_owner(monster), dm_email)
    patch = update.model_dump(exclude_unset=True)
    for field, value in patch.items():
        setattr(monster, field, value)
    session.add(monster)
    session.commit()
    session.refresh(monster)
    return monster


def _names(items: list[Any], limit: int = 5) -> str:
    """Join up to ``limit`` row names for a message, then "and N more"."""
    names = [str(getattr(i, "name", "") or "unnamed") for i in items]
    shown = ", ".join(names[:limit])
    extra = len(names) - limit
    return f"{shown} and {extra} more" if extra > 0 else shown


def monster_in_use_message(session: Session, monster: MonsterStatBlock) -> Optional[str]:
    """Plain words for where a monster is still used, or None when it is free to delete.

    Args:
        session: Active database session.
        monster: The stat block.

    Returns:
        A sentence naming the encounters and NPCs that use it, or None.
    """
    encounters = MonsterRepo.encounters_using(session, monster.id)
    npcs = MonsterRepo.npcs_using(session, monster.id)
    if not encounters and not npcs:
        return None
    parts = []
    if encounters:
        noun = "encounter" if len(encounters) == 1 else "encounters"
        parts.append(f"in {len(encounters)} {noun} ({_names(encounters)})")
    if npcs:
        noun = "NPC" if len(npcs) == 1 else "NPCs"
        parts.append(f"the stat block for {len(npcs)} {noun} ({_names(npcs)})")
    those = "that" if len(encounters) + len(npcs) == 1 else "those"
    return (
        f"{monster.name} is still {' and '.join(parts)}. "
        f"Take it out of {those} first, then delete it."
    )


def delete_monster(session: Session, monster_id: uuid.UUID, dm_email: str) -> None:
    """Delete a monster stat block the DM may edit, unless something still uses it (Plan 132).

    Args:
        session: Active database session.
        monster_id: UUID of the monster.
        dm_email: The requesting DM.

    Raises:
        ValueError: If the monster is not found.
        PermissionError: If it is an SRD row (non-admin) or another DM's homebrew.
        MonsterInUseError: If an encounter or NPC still uses it.
    """
    monster = MonsterRepo.get_by_id(session, monster_id)
    if monster is None:
        raise ValueError(f"Monster {monster_id} not found.")
    require_catalog_editor(monster_owner(monster), dm_email)
    in_use = monster_in_use_message(session, monster)
    if in_use:
        raise MonsterInUseError(in_use)
    MonsterRepo.delete(session, monster)
