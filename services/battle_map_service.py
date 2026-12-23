"""BattleMap service — auth + CRUD for the campaign battle-map library (Plan 42).

Authorization: every operation verifies the caller owns the map's campaign,
reusing ``campaign_service._assert_owner``.

Plan 148 — floors. A board is a map plus the maps whose ``board_id`` names it;
each floor is a whole map of its own. A hidden floor cannot be put on a table
(``table_service`` refuses it), so nothing about it reaches a player until the
DM reveals it. A map's ``dm_image_url`` is only ever returned here, to its owner.
"""

import uuid

from sqlmodel import Session as DBSession

from db.repos.battle_map_repo import BattleMapRepo
from db.repos.campaign_repo import CampaignRepo
from db.repos.table_state_repo import TableStateRepo
from domain.battle_map import BattleMap, BattleMapCreate, BattleMapUpdate
from services import campaign_service


class FloorInUseError(ValueError):
    """A floor change that would pull a map out from under something (Plan 148)."""


def floors_of(db: DBSession, battle_map: BattleMap) -> list[BattleMap]:
    """The floors of the board a map belongs to, in order (Plan 148).

    No authorization inside: the caller has already resolved the map.

    Args:
        db: Active database session.
        battle_map: Any floor of the board.

    Returns:
        Every floor, this one included. Empty when the map has no floors: it
        is alone and its first floor carries no ``floor_name``.
    """
    floors = BattleMapRepo.list_floors(db, battle_map.board_id or battle_map.id)
    if len(floors) > 1:
        return floors
    return floors if floors and floors[0].floor_name else []


def _get_owned_campaign_id(db: DBSession, campaign_id: uuid.UUID, dm_email: str) -> uuid.UUID:
    """Verify the DM owns the campaign; return its id.

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.
        dm_email: Email of the requesting DM.

    Returns:
        The campaign id.

    Raises:
        ValueError: If the campaign does not exist.
        PermissionError: If the DM does not own it.
    """
    campaign = CampaignRepo.get_by_id(db, campaign_id)
    if campaign is None:
        raise ValueError(f"Campaign {campaign_id} not found.")
    campaign_service._assert_owner(campaign, dm_email)
    return campaign.id


def _get_owned_map(db: DBSession, map_id: uuid.UUID, dm_email: str) -> BattleMap:
    """Fetch a battle map and verify the caller owns its campaign.

    Args:
        db: Active database session.
        map_id: UUID of the battle map.
        dm_email: Email of the requesting DM.

    Returns:
        The owned BattleMap.

    Raises:
        ValueError: If the map or its campaign does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    battle_map = BattleMapRepo.get_by_id(db, map_id)
    if battle_map is None:
        raise ValueError(f"Battle map {map_id} not found.")
    _get_owned_campaign_id(db, battle_map.campaign_id, dm_email)
    return battle_map


def list_maps(db: DBSession, campaign_id: uuid.UUID, dm_email: str) -> list[BattleMap]:
    """List a campaign's battle maps (owner only).

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.
        dm_email: Email of the requesting DM.

    Returns:
        Battle maps newest-first.
    """
    _get_owned_campaign_id(db, campaign_id, dm_email)
    return BattleMapRepo.list_for_campaign(db, campaign_id)


def create_map(
    db: DBSession, campaign_id: uuid.UUID, dm_email: str, data: BattleMapCreate
) -> BattleMap:
    """Add a map to a campaign's library, or a floor to a board (owner only).

    Args:
        db: Active database session.
        campaign_id: UUID of the campaign.
        dm_email: Email of the requesting DM.
        data: Validated creation payload. With ``board_id`` the new map becomes
            the last floor of that board (Plan 148).

    Returns:
        The newly-created BattleMap.

    Raises:
        ValueError: If ``board_id`` isn't a first floor in this campaign.
    """
    _get_owned_campaign_id(db, campaign_id, dm_email)
    data.floor_name = (data.floor_name or "").strip() or None
    data.dm_image_url = (data.dm_image_url or "").strip() or None
    if data.board_id is None:
        return BattleMapRepo.create(db, campaign_id, data)
    board = BattleMapRepo.get_by_id(db, data.board_id)
    if board is None or board.campaign_id != campaign_id or board.board_id is not None:
        raise ValueError("That board isn't a map in this campaign.")
    floors = BattleMapRepo.list_floors(db, board.id)
    if not board.floor_name:
        # The first floor needs a name in the switcher once there is a second.
        board.floor_name = board.name[:80]
        db.add(board)
    order = max((f.floor_order for f in floors), default=0) + 1
    return BattleMapRepo.create(db, campaign_id, data, floor_order=order)


def update_map(db: DBSession, map_id: uuid.UUID, dm_email: str, data: BattleMapUpdate) -> BattleMap:
    """Rename / regrid / edit fog regions on a map, or change its floor (owner only).

    Args:
        db: Active database session.
        map_id: UUID of the battle map.
        dm_email: Email of the requesting DM.
        data: Partial update payload.

    Returns:
        The updated BattleMap.

    Raises:
        FloorInUseError: Hiding a floor that is on a table right now.
    """
    battle_map = _get_owned_map(db, map_id, dm_email)
    sent = data.model_fields_set
    if "floor_name" in sent:
        data.floor_name = (data.floor_name or "").strip() or None
    if "dm_image_url" in sent:
        data.dm_image_url = (data.dm_image_url or "").strip() or None
    # The flags are NOT NULL: a null means "leave it".
    for flag in ("grid_drawn", "floor_hidden", "floor_order"):
        if flag in sent and getattr(data, flag) is None:
            data.model_fields_set.discard(flag)
    if data.floor_hidden and not battle_map.floor_hidden:
        if TableStateRepo.count_showing_map(db, battle_map.id):
            raise FloorInUseError(
                "That floor is on the table now. Move the table to another floor first."
            )
    return BattleMapRepo.update(db, battle_map, data)


def delete_map(db: DBSession, map_id: uuid.UUID, dm_email: str) -> bool:
    """Delete a map, first clearing any table state that points at it.

    Args:
        db: Active database session.
        map_id: UUID of the battle map.
        dm_email: Email of the requesting DM.

    Returns:
        True once deleted.

    Raises:
        FloorInUseError: Deleting a first floor that still has other floors.
    """
    battle_map = _get_owned_map(db, map_id, dm_email)
    if battle_map.board_id is None and len(BattleMapRepo.list_floors(db, battle_map.id)) > 1:
        raise FloorInUseError("This map has other floors. Remove those first.")
    TableStateRepo.clear_map_references(db, battle_map.id)
    return BattleMapRepo.delete(db, battle_map)
