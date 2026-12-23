"""Player-view router (Plan 00025).

Public endpoints under ``/api/play/{pc_id}/*`` that let a player at the
table self-service their own character without DM-level credentials. The
character's UUID is the implicit secret — the DM shares each URL out of
band to the right player.

Auth model: NO ``CurrentUser`` dependency. Every endpoint takes the link
secret in the ``{pc_id}`` path segment — the PC's ``play_token`` (SEC-002;
old UUID links work through a grace period) — resolved once by
``api.deps.play_pc_id``, and only ever touches that one PC. ``player_service``
enforces "you can only touch this PC" and rejects writes outside the
allowed table-state scope.
"""

import uuid

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, status
from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError

from api.deps import DB, PlayPcId
from domain.arena import (
    ArenaActBody,
    ArenaBossBody,
    ArenaDuelBody,
    ArenaFoeOption,
    ArenaStartBody,
    ArenaState,
    TurnKit,
)
from domain.beta import FeedbackCreate
from domain.character import (
    CharacterResourceRead,
    NoSpellSlotError,
    PlayerCastBody,
    PlayerCharacter,
    PlayerNotesBody,
    PlayerPrepareBody,
    PlayerRollBody,
)
from domain.character_builder import BuilderOptions, BuildResult, CharacterBuild
from domain.level_up import LevelUpChoices, LevelUpPlan, LevelUpResult
from domain.shop import (
    GiveRequest,
    PurchaseReceipt,
    PurchaseRequest,
    SellReceipt,
    SellRequest,
    TransferReceipt,
)
from domain.side_quest import (
    PartyRecap,
    QuestAdvance,
    QuestCard,
    QuestRecapShare,
    QuestRunView,
    SideQuestConflictError,
    SideQuestNotFoundError,
)
from domain.table_state import PlayerFloorChange, PlayerTokenMove
from services import (
    arena_service,
    beta_service,
    character_builder_service,
    feature_service,
    levelup_service,
    player_service,
    resource_service,
    side_quest_service,
)

router = APIRouter(tags=["play"])

# Never in a player payload: the DM's notes about the PC (Plan 122), the link
# secret and its grace stamp (SEC-002; the phone already holds its own link).
_PLAYER_HIDDEN = {"notes", "play_token", "legacy_uuid_until", "claimed_at"}


# ── Reads ──────────────────────────────────────────────────────────────────────


@router.get("/play/{pc_id}/link")
def get_play_link(pc_id: PlayPcId, db: DB) -> dict:
    """The current link secret for this sheet (SEC-002).

    A phone that opened an old UUID link during the grace period calls this
    and swaps its address for the token link, so it keeps working after the
    grace period ends.

    Args:
        pc_id: The PC, resolved from the link.
        db: Database session.

    Returns:
        ``{"play_key", "pc_id", "campaign_id"}``.
    """
    return player_service.play_link(db, pc_id)


@router.get("/play/{pc_id}", response_model=PlayerCharacter, response_model_exclude=_PLAYER_HIDDEN)
def get_pc(pc_id: PlayPcId, db: DB):
    """Return the PC sheet (read-only) for the player view.

    Args:
        pc_id: UUID of the player character (implicit secret).
        db: Database session.

    Returns:
        Full PlayerCharacterRead projection.
    """
    try:
        return player_service.get_character(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/spellcasting-stats")
def spellcasting_stats(pc_id: PlayPcId, db: DB) -> dict:
    """Computed spell save DC and attack bonus."""
    try:
        return player_service.spellcasting_stats(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/skill-bonuses")
def skill_bonuses(pc_id: PlayPcId, db: DB) -> dict[str, int]:
    """Computed skill bonuses keyed by skill name."""
    try:
        return player_service.skill_bonuses(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/saving-throws")
def saving_throws(pc_id: PlayPcId, db: DB) -> dict[str, int]:
    """Computed saving-throw bonuses by ability."""
    try:
        return player_service.saving_throws(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/spell-slots")
def spell_slots(pc_id: PlayPcId, db: DB):
    """Per-level spell slot state."""
    try:
        return player_service.slot_state(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/spells")
def spells(pc_id: PlayPcId, db: DB):
    """Known and prepared spells (with full spell details)."""
    try:
        return player_service.list_spells(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/features")
def features(pc_id: PlayPcId, db: DB):
    """Class features (with max + spent usage)."""
    try:
        return player_service.list_features(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/inventory")
def inventory(pc_id: PlayPcId, db: DB):
    """Inventory (read-only in player scope)."""
    try:
        return player_service.list_inventory(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/npcs")
def list_visible_npcs(pc_id: PlayPcId, db: DB) -> list[dict]:
    """Return campaign NPCs the player should see (Plan 38 P3-3).

    Public projection: name, role, race, appearance, location, status,
    portrait_url. DM-facing fields (secret, motivation, dialog_hooks,
    notes) are stripped server-side so a curious player hitting the API
    directly can't surface them.
    """
    try:
        return player_service.list_visible_npcs(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/combat-state")
def combat_state(pc_id: PlayPcId, db: DB) -> dict:
    """Conditions + defeated flag for this PC during active combat (Plan 00037).

    Returns ``{in_combat: bool, conditions: list[str], defeated: bool}``.
    Used by the PlayerView to render a Conditions strip next to the HP
    bar so a charmed / prone / poisoned player sees it on their phone.
    """
    try:
        return player_service.combat_state(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/turn-state")
def turn_state(pc_id: PlayPcId, db: DB) -> dict:
    """Is it this PC's turn in any active session combat? (Plan 00028).

    Returns ``{active: true, session_id, round, active_combatant_name}`` when
    a session has this PC as the active combatant. Returns ``{active: false}``
    otherwise. Used by the PlayerView to render the "It's your turn!" banner
    on initial load and after reconnect.
    """
    try:
        return player_service.turn_state(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


# ── Writes (table-state self-service) ─────────────────────────────────────────


@router.post(
    "/play/{pc_id}/damage", response_model=PlayerCharacter, response_model_exclude=_PLAYER_HIDDEN
)
def apply_damage(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Player applies damage to themselves. Body: ``{"amount": <int>}``."""
    try:
        return player_service.apply_damage(db, pc_id, int(body.get("amount", 0)))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post(
    "/play/{pc_id}/heal", response_model=PlayerCharacter, response_model_exclude=_PLAYER_HIDDEN
)
def apply_healing(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Player heals themselves. Body: ``{"amount": <int>}``."""
    try:
        return player_service.apply_healing(db, pc_id, int(body.get("amount", 0)))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post(
    "/play/{pc_id}/death-save",
    response_model=PlayerCharacter,
    response_model_exclude=_PLAYER_HIDDEN,
)
def resolve_death_save(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Player resolves a death save. Body: ``{"d20": <1..20>}``."""
    try:
        return player_service.resolve_death_save(db, pc_id, int(body.get("d20", 0)))
    except ValueError as exc:
        # 422 for invalid d20 / not-dying; 404 if PC missing handled by service
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post(
    "/play/{pc_id}/spend-hit-dice",
    response_model=PlayerCharacter,
    response_model_exclude=_PLAYER_HIDDEN,
)
def spend_hit_dice(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Player spends N hit dice. Body: ``{"count": <int>}``."""
    try:
        return player_service.spend_hit_dice(db, pc_id, int(body.get("count", 0)))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/play/{pc_id}/spell-slots/{level}/expend")
def expend_spell_slot(pc_id: PlayPcId, level: int, db: DB):
    """Player expends one slot of the given level."""
    try:
        return player_service.expend_spell_slot(db, pc_id, level)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/play/{pc_id}/spell-slots/{level}/restore")
def restore_spell_slot(pc_id: PlayPcId, level: int, db: DB):
    """Player restores one slot of the given level (recovery / misclick fix)."""
    try:
        return player_service.restore_spell_slot(db, pc_id, level)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/play/{pc_id}/features/{character_feature_id}/spend")
def spend_feature_use(
    pc_id: PlayPcId,
    character_feature_id: uuid.UUID,
    db: DB,
    amount: int = Query(1, ge=1, le=100),
):
    """Player spends uses of a class feature they own (``amount`` for pools like Lay on Hands)."""
    try:
        return player_service.spend_feature(db, pc_id, character_feature_id, amount)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.get("/play/{pc_id}/level-up", response_model=LevelUpPlan)
def level_up_plan(pc_id: PlayPcId, db: DB) -> LevelUpPlan:
    """The level-up guide for this PC's next level, once the DM has granted it (Plan 115).

    Args:
        pc_id: UUID of the player character (implicit secret).
        db: Database session.

    Returns:
        LevelUpPlan.
    """
    try:
        return levelup_service.plan_for(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/level-up", response_model=LevelUpResult)
def level_up_apply(pc_id: PlayPcId, body: LevelUpChoices, db: DB) -> LevelUpResult:
    """Spend one granted level with the player's choices (Plan 115).

    Args:
        pc_id: UUID of the player character (implicit secret).
        body: The guide's choices.
        db: Database session.

    Returns:
        LevelUpResult.
    """
    try:
        return levelup_service.apply(db, pc_id, body)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.patch(
    "/play/{pc_id}/state", response_model=PlayerCharacter, response_model_exclude=_PLAYER_HIDDEN
)
def patch_state(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Bounded player-scope PATCH.

    Accepted fields: ``temp_hp`` (Plan 122), ``heroic_inspiration``, ``concentration_on``,
    ``exhaustion``, ``cp``, ``sp``, ``ep``, ``gp``, ``pp``, and ``player_name``
    (1-100 characters, Plan 128). Anything else raises 403 — those are DM-only.
    A value out of bounds is a 422 with field-level errors the phone can word.
    """
    try:
        return player_service.patch_state(db, pc_id, body)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=jsonable_encoder(exc.errors(include_url=False, include_input=False)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


# ── Gear and appearance (Plan 48) ─────────────────────────────────────────────


@router.get("/play/{pc_id}/gear")
def list_gear(pc_id: PlayPcId, db: DB) -> list[dict]:
    """Inventory joined with item details for the paper-doll equipment list.

    Args:
        pc_id: UUID of the player character.
        db: Database session.

    Returns:
        Gear rows with name/type/rarity/image + equipped state.
    """
    try:
        return player_service.list_gear(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.patch(
    "/play/{pc_id}/appearance",
    response_model=PlayerCharacter,
    response_model_exclude=_PLAYER_HIDDEN,
)
def set_appearance(pc_id: PlayPcId, body: dict, db: DB) -> PlayerCharacter:
    """Save the player's appearance notes.

    Args:
        pc_id: UUID of the player character.
        body: ``{"appearance": "<text>"}``.
        db: Database session.

    Returns:
        The refreshed PC.
    """
    try:
        return player_service.set_appearance(db, pc_id, str(body.get("appearance", "")))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/gear/{character_item_id}/equip")
def set_equipped(pc_id: PlayPcId, character_item_id: uuid.UUID, body: dict, db: DB):
    """Equip or unequip one of this PC's own inventory rows.

    Args:
        pc_id: UUID of the player character.
        character_item_id: UUID of the inventory row.
        body: ``{"equipped": true|false}``.
        db: Database session.

    Returns:
        The updated inventory row.
    """
    try:
        return player_service.set_equipped(
            db, pc_id, character_item_id, bool(body.get("equipped", True))
        )
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/join/{campaign_id}/options", response_model=BuilderOptions)
def join_options(
    campaign_id: uuid.UUID, db: DB, code: str | None = Query(default=None, max_length=12)
) -> BuilderOptions:
    """The SRD compendium the character creator renders (Plan 74).

    Args:
        campaign_id: UUID of the campaign (capability URL).
        db: Database session.
        code: The campaign's join code, when it has one (Plan 83).

    Returns:
        BuilderOptions.
    """
    try:
        player_service.check_join_code(db, campaign_id, code)
        return character_builder_service.options(db, campaign_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post(
    "/play/join/{campaign_id}/characters",
    response_model=BuildResult,
    status_code=status.HTTP_201_CREATED,
)
def join_create_character(
    campaign_id: uuid.UUID,
    body: CharacterBuild,
    db: DB,
    code: str | None = Query(default=None, max_length=12),
) -> BuildResult:
    """A player creates their own character in the campaign (Plan 74).

    Args:
        campaign_id: UUID of the campaign (capability URL).
        body: The finished build.
        db: Database session.
        code: The campaign's join code, when it has one (Plan 83).

    Returns:
        BuildResult with the new pc_id.
    """
    try:
        player_service.check_join_code(db, campaign_id, code)
        result = character_builder_service.create(db, campaign_id, body)
        # Whoever built it has it, from the first second (Plan 139).
        player_service.claim_character(db, uuid.UUID(result.pc_id))
        return result
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.post("/play/{pc_id}/claim")
def claim_character(pc_id: PlayPcId, db: DB) -> dict:
    """Say a player has this character on their phone (Plan 139).

    The party's join list stops opening it from now on. Safe to repeat.

    Args:
        pc_id: UUID of the player character (capability URL).
        db: Database session.

    Returns:
        ``{"claimed": True}``.
    """
    try:
        player_service.claim_character(db, pc_id)
        return {"claimed": True}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/campaign")
def get_campaign_name(pc_id: PlayPcId, db: DB) -> dict:
    """Player-safe campaign name (share cards, Plan 68).

    Args:
        pc_id: UUID of the player character (capability URL).
        db: Database session.

    Returns:
        ``{"name": <campaign name>}``.
    """
    try:
        return player_service.get_campaign_name(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/roll")
def throw_dice(pc_id: PlayPcId, body: PlayerRollBody, db: DB) -> dict:
    """Roll dice server-side and show them on the table (Plan 66).

    Args:
        pc_id: UUID of the player character (capability URL).
        body: Die code, count, modifier, optional label.
        db: Database session.

    Returns:
        ``{"die", "rolls", "modifier", "total", "session_id"}``.
    """
    try:
        return player_service.throw_dice(
            db,
            pc_id,
            body.die,
            count=body.count,
            modifier=body.modifier,
            label=body.label,
            mode=body.mode,
            real=body.real,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/buy")
def buy_item(pc_id: PlayPcId, body: PurchaseRequest, db: DB) -> PurchaseReceipt:
    """Buy one stocked item with coin; deducts the purse, fills the pack.

    Args:
        pc_id: UUID of the buying player character.
        body: The shop_items row being bought.
        db: Database session.

    Returns:
        A PurchaseReceipt (item, price, remaining stock, new purse).
    """
    try:
        return player_service.buy_item(db, pc_id, body.shop_item_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        msg = str(exc)
        # Business refusals (sold out / short on coin / barter-only) are 409s,
        # not 404s — the resource exists, the sale just can't happen.
        if "not found" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)


@router.post("/play/{pc_id}/sell")
def sell_item(pc_id: PlayPcId, body: SellRequest, db: DB) -> SellReceipt:
    """Sell one unit of an inventory row to a vendor; credits the purse.

    Args:
        pc_id: UUID of the selling player character.
        body: The character_items row being sold.
        db: Database session.

    Returns:
        A SellReceipt (item, coin gained, quantity left, new purse).
    """
    try:
        return player_service.sell_item(db, pc_id, body.character_item_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        msg = str(exc)
        if "not found" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)


@router.get("/play/join/{campaign_id}")
def join_roster(
    campaign_id: uuid.UUID, db: DB, code: str | None = Query(default=None, max_length=12)
) -> list[dict]:
    """Party roster for the QR join page (Plan 63) — names + portraits only.

    A character a player already has comes without its link (Plan 139).

    Args:
        campaign_id: UUID of the campaign (the capability).
        db: Database session.
        code: The campaign's join code, when it has one (Plan 83).

    Returns:
        Player-safe roster rows.
    """
    try:
        player_service.check_join_code(db, campaign_id, code)
        return player_service.join_roster(db, campaign_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))


@router.get("/play/{pc_id}/arena/foes", response_model=list[ArenaFoeOption])
def arena_foes(pc_id: PlayPcId, db: DB) -> list[ArenaFoeOption]:
    """Catalog foes for the Practice Arena, flagged when they fit the level (Plan 84).

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        Foes sorted by CR then name.
    """
    try:
        return arena_service.list_foes(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/play/{pc_id}/arena/beasts", response_model=list[ArenaFoeOption])
def arena_beasts(pc_id: PlayPcId, db: DB) -> list[ArenaFoeOption]:
    """Wild Shape forms within the druid's CR cap (Plan 87).

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        Catalog beasts, strongest first.
    """
    try:
        return arena_service.list_beasts(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/arena/start", response_model=ArenaState)
def arena_start(pc_id: PlayPcId, body: ArenaStartBody, db: DB) -> ArenaState:
    """Start a practice fight from the PC's real sheet (Plan 84). Nothing is written.

    Args:
        pc_id: UUID of the player character (the capability).
        body: A specific foe, or none for one that fits the level.
        db: Database session.

    Returns:
        The opening fight state.
    """
    try:
        return arena_service.start(db, pc_id, body.monster_id)
    except ValueError as exc:
        code = (
            status.HTTP_404_NOT_FOUND
            if "not found" in str(exc)
            else status.HTTP_422_UNPROCESSABLE_ENTITY
        )
        raise HTTPException(status_code=code, detail=str(exc))


@router.post("/play/{pc_id}/arena/duel", response_model=ArenaState)
def arena_duel(pc_id: PlayPcId, body: ArenaDuelBody, db: DB) -> ArenaState:
    """Start a hot-seat duel between the table's own characters (Plan 101).

    One device, passed round. Initiative is rolled fresh. Nothing is written to
    anybody's sheet.

    Args:
        pc_id: The character whose link opened the arena (the capability).
        body: Two or more characters to put in the ring.
        db: Database session.

    Returns:
        The opening fight state, with the first player up.
    """
    if pc_id not in body.pc_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="You have to be in your own duel."
        )
    try:
        return arena_service.start_duel(db, body.pc_ids)
    except ValueError as exc:
        code = (
            status.HTTP_404_NOT_FOUND
            if "not found" in str(exc)
            else status.HTTP_422_UNPROCESSABLE_ENTITY
        )
        raise HTTPException(status_code=code, detail=str(exc))


@router.post("/play/{pc_id}/arena/boss", response_model=ArenaState)
def arena_boss(pc_id: PlayPcId, body: ArenaBossBody, db: DB) -> ArenaState:
    """The party against one monster, your friends played by the referee (Plan 101).

    Args:
        pc_id: The character whose link opened the arena (the capability).
        body: The party, the boss, and which character you drive.
        db: Database session.

    Returns:
        The opening fight state.
    """
    if pc_id != body.controlled or pc_id not in body.pc_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="You can only drive your own character."
        )
    try:
        return arena_service.start_boss(db, body.pc_ids, body.monster_id, body.controlled)
    except ValueError as exc:
        code = (
            status.HTTP_404_NOT_FOUND
            if "not found" in str(exc)
            else status.HTTP_422_UNPROCESSABLE_ENTITY
        )
        raise HTTPException(status_code=code, detail=str(exc))


@router.get("/play/{pc_id}/arena/party")
def arena_party(pc_id: PlayPcId, db: DB) -> list[dict]:
    """The characters in this campaign, for the duelling hall's picker (Plan 101).

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        One row per character: id, name, class, level and portrait.
    """
    try:
        return player_service.party_for_arena(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/arena/act", response_model=ArenaState)
def arena_act(pc_id: PlayPcId, body: ArenaActBody, db: DB) -> ArenaState:
    """Take one action in a practice fight (Plan 84).

    Args:
        pc_id: UUID of the player character (the capability).
        body: The state the phone holds plus the action.
        db: Database session.

    Returns:
        The updated fight state.
    """
    if body.state.pc_id != pc_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="That fight isn't yours.")
    try:
        return arena_service.act(db, body.state, body.action)
    except ValueError as exc:
        code = (
            status.HTTP_404_NOT_FOUND
            if "not found" in str(exc)
            else status.HTTP_422_UNPROCESSABLE_ENTITY
        )
        raise HTTPException(status_code=code, detail=str(exc))


@router.get("/play/{pc_id}/live-session")
def live_session(pc_id: PlayPcId, db: DB) -> dict:
    """The session the phone's table link should open (Plan 83).

    Args:
        pc_id: UUID of the player character (the capability).
        db: Database session.

    Returns:
        ``{"session_id", "title"}``; both None when there are no sessions yet.
    """
    try:
        return player_service.live_session(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/table/move")
def move_own_token(pc_id: PlayPcId, body: PlayerTokenMove, db: DB) -> dict:
    """A player drags their own token on the remote table (Plan 83).

    Args:
        pc_id: UUID of the player character (the capability).
        body: Session id and the new position in image pixels.
        db: Database session.

    Returns:
        ``{"id", "x", "y"}`` of the moved token.
    """
    try:
        return player_service.move_own_token(db, pc_id, body.session_id, body.x, body.y)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.post("/play/{pc_id}/table/floor")
def change_floor(pc_id: PlayPcId, body: PlayerFloorChange, db: DB) -> dict:
    """A player takes the party to another floor of the map that is showing (Plan 149).

    Args:
        pc_id: UUID of the player character (the capability).
        body: Session id and the floor to go to.
        db: Database session.

    Returns:
        ``{"floor_id", "moved"}``.
    """
    try:
        return player_service.change_floor(db, pc_id, body.session_id, body.floor_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))


@router.get("/play/{pc_id}/party")
def list_party(pc_id: PlayPcId, db: DB) -> list[dict]:
    """Names + ids of campaign-mates (for the pool-coin dropdown).

    Args:
        pc_id: UUID of the requesting player character.
        db: Database session.

    Returns:
        [{"id", "character_name"}] for the rest of the party.
    """
    try:
        return player_service.list_party(db, pc_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/give")
def give_coin(pc_id: PlayPcId, body: GiveRequest, db: DB) -> TransferReceipt:
    """Pass coin to a party member (pooling for group purchases).

    Args:
        pc_id: UUID of the giving player character.
        body: Recipient + amount in gp.
        db: Database session.

    Returns:
        A TransferReceipt (recipient, amount, sender's new purse).
    """
    try:
        return player_service.give_coin(db, pc_id, body.to_pc_id, body.amount_gp)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        msg = str(exc)
        if "not found" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)


@router.post("/play/{pc_id}/use-item")
def use_item(pc_id: PlayPcId, body: dict, db: DB) -> dict:
    """Use a consumable from the pack on yourself or a party member.

    Body: ``{"character_item_id": "<uuid>", "target_pc_id": "<uuid>"?}``.

    Args:
        pc_id: UUID of the acting player character.
        body: Inventory row + optional target.
        db: Database session.

    Returns:
        Receipt: item/target names, roll detail, amount, target HP.
    """
    try:
        target = body.get("target_pc_id")
        return player_service.use_item(
            db,
            pc_id,
            uuid.UUID(str(body.get("character_item_id"))),
            uuid.UUID(str(target)) if target else None,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except ValueError as exc:
        msg = str(exc)
        if "not found" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)


# ── Plan 122 — the companion phone ────────────────────────────────────────────


def _companion_error(exc: Exception) -> HTTPException:
    """Unknown link or spell → 404; no slot left → 409; a rules problem → 422."""
    if isinstance(exc, LookupError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    if isinstance(exc, NoSpellSlotError):
        return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))


@router.get("/play/{pc_id}/turn-kit", response_model=TurnKit)
def turn_kit(pc_id: PlayPcId, db: DB) -> TurnKit:
    """What this character can do on a turn: actions, bonus actions, reactions, tips.

    Args:
        pc_id: UUID of the player character (capability URL).
        db: Database session.

    Returns:
        The turn kit.
    """
    try:
        return player_service.turn_kit(db, pc_id)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.get("/play/{pc_id}/class-features")
def class_features(pc_id: PlayPcId, db: DB) -> list[dict]:
    """Every class and subclass feature this character has at its level (Plan 128).

    Passive ones too (Extra Attack, Weapon Mastery, auras), each with a
    plain-words note; the tracked uses stay on ``/features``.

    Args:
        pc_id: UUID of the player character (capability URL).
        db: Database session.

    Returns:
        ``[{"name", "level", "source": "class"|"subclass", "note"}]`` in level order.
    """
    try:
        return feature_service.list_class_features_for_player(db, pc_id)
    except LookupError as exc:
        raise _companion_error(exc)


@router.post("/play/{pc_id}/spells/{character_spell_id}/cast")
def cast_spell(
    pc_id: PlayPcId, character_spell_id: uuid.UUID, body: PlayerCastBody, db: DB
) -> dict:
    """Cast a spell from the phone: the slot is spent and concentration starts.

    Args:
        pc_id: UUID of the player character (capability URL).
        character_spell_id: The character's spell-list row.
        body: Slot level and whether it's cast as a ritual.
        db: Database session.

    Returns:
        ``{"spell", "slot_level", "concentration", "heal_dice"}`` (``heal_dice`` is set
        for healing spells, e.g. ``"2d8+3"``).
    """
    try:
        return player_service.cast_spell(
            db, pc_id, character_spell_id, slot_level=body.slot_level, ritual=body.ritual
        )
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.post("/play/{pc_id}/spells/{character_spell_id}/prepare")
def prepare_spell(
    pc_id: PlayPcId, character_spell_id: uuid.UUID, body: PlayerPrepareBody, db: DB
) -> dict:
    """Prepare or unprepare a spell (classes that change spells after a Long Rest).

    Args:
        pc_id: UUID of the player character (capability URL).
        character_spell_id: The character's spell-list row.
        body: The new prepared state.
        db: Database session.

    Returns:
        ``{"id", "prepared", "count", "cap"}``.
    """
    try:
        return player_service.set_spell_prepared(db, pc_id, character_spell_id, body.prepared)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.put("/play/{pc_id}/notes")
def put_notes(pc_id: PlayPcId, body: PlayerNotesBody, db: DB) -> dict:
    """Save the player's notes on this character (anyone with the link can read them).

    Args:
        pc_id: UUID of the player character (capability URL).
        body: The notes text (up to 4,000 characters).
        db: Database session.

    Returns:
        ``{"player_notes": text}``.
    """
    try:
        return player_service.set_player_notes(db, pc_id, body.text)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.post("/play/{pc_id}/feedback", status_code=status.HTTP_201_CREATED)
def send_feedback(
    pc_id: PlayPcId, body: FeedbackCreate, db: DB, background: BackgroundTasks
) -> dict:
    """A player sends feedback from their phone (Plan 128); no account needed.

    The note joins the beta's feedback inbox under the character, and the
    feedback channel is pinged after the response is sent.

    Args:
        pc_id: UUID of the player character (capability URL).
        body: Kind, text, page and viewport.
        db: Database session.
        background: Runs the feedback ping after responding.

    Returns:
        ``{"id": <note id>}``.
    """
    try:
        note, sender = player_service.send_feedback(db, pc_id, body)
    except LookupError as exc:
        raise _companion_error(exc)
    background.add_task(beta_service.notify, note, sender)
    return {"id": str(note.id)}


# ── Counters (Plan 135) ────────────────────────────────────────────────────────
# The character's counters (a homebrew subclass's Superiority Dice, hand-made ones): the
# player lists, spends and restores them; adding or changing them is the DM's, like features.


@router.get("/play/{pc_id}/resources", response_model=list[CharacterResourceRead])
def list_resources(pc_id: PlayPcId, db: DB) -> list[CharacterResourceRead]:
    """This character's counters, with sizes and dice at its level.

    Args:
        pc_id: The character, resolved from the link.
        db: Database session.

    Returns:
        Subclass counters first, then hand-made ones.
    """
    try:
        return resource_service.list_for_player(db, pc_id)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.post("/play/{pc_id}/resources/{resource_id}/spend", response_model=CharacterResourceRead)
def spend_resource(
    pc_id: PlayPcId,
    resource_id: uuid.UUID,
    db: DB,
    amount: int = Query(1, ge=1, le=100),
) -> CharacterResourceRead:
    """The player spends uses of one of this character's counters (404 for anyone else's).

    Args:
        pc_id: The character, resolved from the link.
        resource_id: The counter.
        db: Database session.
        amount: How many uses (default 1).

    Returns:
        The counter after the change.
    """
    try:
        return resource_service.spend_for_player(db, pc_id, resource_id, amount)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


@router.post("/play/{pc_id}/resources/{resource_id}/restore", response_model=CharacterResourceRead)
def restore_resource(
    pc_id: PlayPcId,
    resource_id: uuid.UUID,
    db: DB,
    amount: int = Query(1, ge=1, le=100),
) -> CharacterResourceRead:
    """The player gives uses back (a misclick fix) on one of this character's counters.

    Args:
        pc_id: The character, resolved from the link.
        resource_id: The counter.
        db: Database session.
        amount: How many uses (default 1).

    Returns:
        The counter after the change.
    """
    try:
        return resource_service.restore_for_player(db, pc_id, resource_id, amount)
    except (LookupError, ValueError) as exc:
        raise _companion_error(exc)


# ---------------------------------------------------------------------------
# Plan 136 — side quests: only the current step ever leaves the server
# ---------------------------------------------------------------------------


@router.get("/play/{pc_id}/side-quests", response_model=list[QuestCard])
def list_side_quests(pc_id: PlayPcId, db: DB) -> list[QuestCard]:
    """This character's side quests, newest first.

    Args:
        pc_id: The character, resolved from the link.
        db: Database session.

    Returns:
        The cards for the Now screen and the Journal.
    """
    return side_quest_service.list_cards(db, pc_id)


@router.get("/play/{pc_id}/side-quests/recaps", response_model=list[PartyRecap])
def side_quest_recaps(pc_id: PlayPcId, db: DB) -> list[PartyRecap]:
    """What the party has told each other about their side quests. Declared before ``{run_id}``.

    Args:
        pc_id: The character, resolved from the link.
        db: Database session.

    Returns:
        Who said what, newest first.
    """
    return side_quest_service.party_recaps(db, pc_id)


@router.put("/play/{pc_id}/side-quests/{run_id}/recap", response_model=QuestRunView)
def share_side_quest_recap(
    pc_id: PlayPcId, run_id: uuid.UUID, body: QuestRecapShare, db: DB
) -> QuestRunView:
    """Tell the party what happened on a finished quest. Empty words take it back.

    Args:
        pc_id: The character, resolved from the link.
        run_id: The run.
        body: The player's words.
        db: Database session.

    Returns:
        The run as it now stands.
    """
    try:
        return side_quest_service.share_recap(db, pc_id, run_id, body)
    except SideQuestNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except SideQuestConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


@router.post("/play/{pc_id}/side-quests/{run_id}/start-over", response_model=QuestRunView)
def start_side_quest_over(pc_id: PlayPcId, run_id: uuid.UUID, db: DB) -> QuestRunView:
    """Plan 142: put a practice run back at the first step. A real run is a 409.

    Args:
        pc_id: The character, resolved from the link.
        run_id: The run.
        db: Database session.

    Returns:
        The first step.
    """
    try:
        return side_quest_service.start_over(db, pc_id, run_id)
    except SideQuestNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except SideQuestConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


@router.get("/play/{pc_id}/side-quests/{run_id}", response_model=QuestRunView)
def get_side_quest(pc_id: PlayPcId, run_id: uuid.UUID, db: DB) -> QuestRunView:
    """The current step of this character's run. Anyone else's run is a 404.

    Args:
        pc_id: The character, resolved from the link.
        run_id: The run.
        db: Database session.

    Returns:
        The current step, without its DC or links.
    """
    try:
        return side_quest_service.get_view(db, pc_id, run_id)
    except SideQuestNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/side-quests/{run_id}/open", response_model=QuestRunView)
def open_side_quest(pc_id: PlayPcId, run_id: uuid.UUID, db: DB) -> QuestRunView:
    """Open a new quest. Opening twice changes nothing.

    Args:
        pc_id: The character, resolved from the link.
        run_id: The run.
        db: Database session.

    Returns:
        The first step.
    """
    try:
        return side_quest_service.open_run(db, pc_id, run_id)
    except SideQuestNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.post("/play/{pc_id}/side-quests/{run_id}/advance", response_model=QuestRunView)
def advance_side_quest(
    pc_id: PlayPcId, run_id: uuid.UUID, body: QuestAdvance, db: DB
) -> QuestRunView:
    """Take a move on the current step. A stale ``step_id`` changes nothing (a double tap).

    Args:
        pc_id: The character, resolved from the link.
        run_id: The run.
        body: The move.
        db: Database session.

    Returns:
        Wherever the run is now.
    """
    try:
        return side_quest_service.advance(db, pc_id, run_id, body)
    except SideQuestNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))
