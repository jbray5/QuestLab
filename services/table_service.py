"""Table service — live projected battle-map surface for the Table View (Plan 42).

Two audiences:
- The DM console (Session HUD) reads/writes the raw ``TableState`` — auth via
  session ownership.
- The projector reads ``get_projection`` — NO auth (capability URL, session
  UUID is the secret, same model as /play). The projection is deliberately
  thin: revealed fog + tokens + darkness + which token glows, plus the turn
  order and the party's own HP while a fight runs (Plan 83). It never carries
  foe HP, DM notes, or the names of unrevealed regions.

Plan 148 — floors. The table's active map is the active floor, so every player
surface follows it as it follows any map change. Tokens carry the floor they
stand on; the projection drops the ones on another floor. A hidden floor is
refused as the active map, and the projection never builds from one, so its
picture, name and id cannot reach a player before the DM reveals it. A map's
DM-only picture is never copied into the projection.
"""

import uuid
from typing import Optional

from sqlmodel import Session as DBSession

from db.repos.adventure_repo import AdventureRepo
from db.repos.battle_map_repo import BattleMapRepo
from db.repos.character_repo import CharacterRepo
from db.repos.monster_repo import MonsterRepo
from db.repos.session_repo import SessionCombatantRepo, SessionRepo
from db.repos.table_state_repo import TableStateRepo
from domain.enums import CreatureSize
from domain.table_state import (
    InitiativeEntry,
    LampGlow,
    MapDress,
    TableFloor,
    TableMap,
    TableProjection,
    TableState,
    TableStateRead,
    TableStateUpdate,
    Token,
)
from integrations.event_bus import publish_table_ping, publish_table_updated, recent_table_rolls
from services import battle_map_service, session_service, table_stage
from services.table_stage import stem as _stem


def get_table_state(db: DBSession, session_id: uuid.UUID, dm_email: str) -> TableStateRead:
    """Return the DM-side raw table state, creating an empty one if needed.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.

    Returns:
        The TableStateRead for the console.

    Raises:
        ValueError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
    """
    session_service.get_session(db, session_id, dm_email)  # ownership check
    state = TableStateRepo.get_or_create(db, session_id)
    return TableStateRead.model_validate(state)


def _rescale_tokens_for_map(
    tokens: list[dict],
    old_map: Optional[object],
    new_map: object,
) -> list[dict]:
    """Move tokens to the same *relative* spot on a differently-sized map (Plan 96).

    Token coordinates are absolute image pixels, so switching from a small map
    to a large one used to leave every token inside the old map's footprint —
    the whole party clumped in one corner. Carrying the fractional position
    across keeps the arrangement and puts it on the new board.

    Args:
        tokens: The stored token dicts.
        old_map: The battle map the coordinates were authored against, if any.
        new_map: The map being switched to.

    Returns:
        The tokens with x/y rescaled and clamped inside the new map.
    """
    ow = float(getattr(old_map, "width", 0) or 0)
    oh = float(getattr(old_map, "height", 0) or 0)
    nw = float(getattr(new_map, "width", 0) or 0)
    nh = float(getattr(new_map, "height", 0) or 0)
    if not (ow and oh and nw and nh) or (ow == nw and oh == nh):
        return tokens
    # Copy rather than mutate: the caller's list holds the rows SQLAlchemy
    # loaded, and editing those in place leaves old and new looking identical,
    # so no UPDATE is ever emitted.
    moved: list[dict] = []
    for token in tokens:
        fresh = dict(token)
        # Plan 153 — a waiting token was set up on one map and stays where it was put.
        if table_stage.staged(fresh):
            moved.append(fresh)
            continue
        try:
            fresh["x"] = round(min(max(float(fresh.get("x", 0)) / ow, 0.0), 1.0) * nw, 2)
            fresh["y"] = round(min(max(float(fresh.get("y", 0)) / oh, 0.0), 1.0) * nh, 2)
        except (TypeError, ValueError):  # a malformed token keeps its coords
            pass
        moved.append(fresh)
    return moved


def update_table_state(
    db: DBSession, session_id: uuid.UUID, dm_email: str, update: TableStateUpdate
) -> TableStateRead:
    """Apply a partial update to the table surface and notify the Table View.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        update: Partial update payload.

    Returns:
        The refreshed TableStateRead.

    Raises:
        ValueError: If the session or a referenced map does not exist / is not
            in this session's campaign.
        PermissionError: If the DM does not own the campaign.
    """
    game_session = session_service.get_session(db, session_id, dm_email)
    state = TableStateRepo.get_or_create(db, session_id)
    patch = update.model_dump(exclude_unset=True)

    switched_to = None
    if "active_map_id" in patch and patch["active_map_id"] is not None:
        battle_map = BattleMapRepo.get_by_id(db, patch["active_map_id"])
        campaign_id = session_service.get_campaign_id_for_adventure(db, game_session.adventure_id)
        if battle_map is None or battle_map.campaign_id != campaign_id:
            raise ValueError("Battle map not found in this session's campaign.")
        # Plan 148 — a hidden floor never goes on the table: reveal it first.
        if battle_map.floor_hidden:
            raise ValueError("That floor is hidden. Reveal it before putting it on the table.")
        if patch["active_map_id"] != state.active_map_id:
            switched_to = battle_map
        # Plan 113 — staging a map puts it on the session's shelf. Plan 148 —
        # a floor puts its board there, once.
        if "map_shelf" not in patch:
            shelf = [str(m) for m in (state.map_shelf or [])]
            on_shelf = str(battle_map.board_id or battle_map.id)
            if on_shelf not in shelf:
                patch["map_shelf"] = shelf + [on_shelf]

    # Plan 160 — a lamp is lit, or put out, on the map the table is showing; every other
    # map's lamps stay as they were.
    if "lamp_glow" in patch:
        glow = patch.pop("lamp_glow")
        on_map = patch.get("active_map_id", state.active_map_id)
        if on_map is not None:
            lit = {k: dict(v) for k, v in (state.lamp_glow or {}).items()}
            if glow is None:
                lit.pop(str(on_map), None)
            else:
                lit[str(on_map)] = glow if isinstance(glow, dict) else glow.model_dump()
            patch["lamp_glow"] = lit or None

    # Plan 162 — how the map on the table is drawn, its lamp's mark and the DM's round
    # notes: each is kept for that one map and leaves every other map's alone.
    dress_keys = [k for k in ("look", "mark", "round_notes") if k in patch]
    if dress_keys:
        changes = {k: patch.pop(k) for k in dress_keys}
        on_map = patch.get("active_map_id", state.active_map_id)
        if on_map is not None:
            dressed = {k: dict(v) for k, v in (state.map_dress or {}).items()}
            mine = MapDress.model_validate(dressed.get(str(on_map)) or {})
            if "look" in changes:
                mine.look = changes["look"]
            if "mark" in changes:
                mine.mark = bool(changes["mark"])
            if "round_notes" in changes:
                mine = MapDress(look=mine.look, mark=mine.mark, rounds=changes["round_notes"] or {})
            if mine.look is None and not mine.mark and not mine.rounds:
                dressed.pop(str(on_map), None)
            else:
                dressed[str(on_map)] = mine.model_dump()
            patch["map_dress"] = dressed or None
    if "aside_label" in patch:
        patch["aside_label"] = (patch["aside_label"] or "").strip() or None

    # Normalize nested pydantic models (tokens) to plain JSON-able dicts.
    if "tokens" in patch and patch["tokens"] is not None:
        patch["tokens"] = [t if isinstance(t, dict) else t.model_dump() for t in patch["tokens"]]

    if switched_to is not None:
        old_map = BattleMapRepo.get_by_id(db, state.active_map_id) if state.active_map_id else None
        # Plan 148 — moving between floors of one board leaves every token on
        # its own floor, where it stood.
        same_board = old_map is not None and (old_map.board_id or old_map.id) == (
            switched_to.board_id or switched_to.id
        )
        # Plan 96 — a map swap carries the tokens over by fraction, so the party
        # never lands clumped inside the old map's footprint. Only when the caller
        # is not already setting positions itself.
        if not same_board and "tokens" not in patch:
            going = list(state.tokens or [])
            # A monster the players were shown stays on the map it stood on; only
            # the party and whoever walks with it come along.
            if old_map is not None:
                left_floors = {str(f.id) for f in battle_map_service.floors_of(db, old_map)}
                going = table_stage.left_behind(going, str(old_map.id), left_floors)
            carried = _rescale_tokens_for_map(going, old_map, switched_to)
            if carried:
                patch["tokens"] = carried
        # Plan 148 — arriving on a board from somewhere else, everyone who came
        # along stands on the floor the table arrived at.
        floor_ids = {str(f.id) for f in battle_map_service.floors_of(db, switched_to)}
        if floor_ids and not same_board:
            arriving = patch["tokens"] if patch.get("tokens") is not None else state.tokens
            patch["tokens"] = [
                (
                    dict(t)
                    if t.get("floor") in floor_ids or table_stage.staged(t)
                    else {**t, "floor": str(switched_to.id)}
                )
                for t in (arriving or [])
            ]

    for field, value in patch.items():
        setattr(state, field, value)
    TableStateRepo.save(db, state)
    publish_table_updated(session_id)
    return TableStateRead.model_validate(state)


def ping(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    x: float,
    y: float,
    kind: Optional[str] = None,
    amount: Optional[int] = None,
) -> None:
    """Broadcast a transient ping or FX event to the table (owner only).

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        x: X in image-pixel coords.
        y: Y in image-pixel coords.
        kind: Optional FX kind (fire/frost/heal/arcane/hit/howl/thunder/sting).
        amount: Optional damage number for 'hit'.
    """
    session_service.get_session(db, session_id, dm_email)  # ownership check
    publish_table_ping(session_id, x, y, kind=kind, amount=amount)


def _save_tokens(
    db: DBSession, session_id: uuid.UUID, state: TableState, tokens: list[dict]
) -> TableStateRead:
    """Persist a rewritten token list and tell every watching surface.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        state: The loaded table state row to write back.
        tokens: The full replacement token list, as plain dicts.

    Returns:
        The refreshed TableStateRead.
    """
    state.tokens = tokens
    TableStateRepo.save(db, state)
    publish_table_updated(session_id)
    return TableStateRead.model_validate(state)


def stand_down(db: DBSession, session_id: uuid.UUID, dm_email: str, group: str) -> TableStateRead:
    """Flip every token in ``group`` from hostile to neutral in one action (Plan 72).

    The fight can be won by something other than hit points (a gate opens,
    a bell rings) — every standing enemy in the group stops being an enemy
    at once, and the board shows it: red rings turn grey.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        group: The token group tag to stand down.

    Returns:
        The refreshed TableStateRead.

    Raises:
        ValueError: If the session has no table state.
        PermissionError: If the DM does not own the campaign.
    """
    session_service.get_session(db, session_id, dm_email)
    state = TableStateRepo.get_by_session(db, session_id)
    if state is None:
        raise ValueError("No table state for this session.")
    tokens = []
    for raw in state.tokens or []:
        t = dict(raw)
        if t.get("group") == group and t.get("kind") == "monster":
            t["kind"] = "custom"
            t["color"] = "#9aa0b4"
        tokens.append(t)
    return _save_tokens(db, session_id, state, tokens)


def show_tokens(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    ids: Optional[list[str]] = None,
    group: Optional[str] = None,
) -> TableStateRead:
    """Show the players tokens that were waiting on the map (Plan 153).

    One action for the moment a set-up scene begins: every token standing on
    the map that is showing appears on every screen at once. ``ids`` or
    ``group`` narrow it to some of them. Tokens still in the tray have no place
    on the map and are not touched: those are dropped in one at a time.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        ids: Only these tokens, when given.
        group: Only this group's tokens, when given.

    Returns:
        The refreshed TableStateRead.

    Raises:
        ValueError: If the session has no table state.
        PermissionError: If the DM does not own the campaign.
    """
    session_service.get_session(db, session_id, dm_email)
    state = TableStateRepo.get_by_session(db, session_id)
    if state is None:
        raise ValueError("No table state for this session.")
    here = str(state.active_map_id) if state.active_map_id else None
    shown_map = BattleMapRepo.get_by_id(db, state.active_map_id) if state.active_map_id else None
    has_floors = shown_map is not None and bool(battle_map_service.floors_of(db, shown_map))
    wanted = set(ids) if ids is not None else None
    tokens = []
    for raw in state.tokens or []:
        t = dict(raw)
        waiting = t.get("stage") == table_stage.HELD and t.get("floor") in (None, here)
        chosen = (wanted is None or t.get("id") in wanted) and (
            group is None or t.get("group") == group
        )
        if waiting and chosen:
            t["stage"] = None
            # On a map without floors it is a token like any other from here on.
            if not has_floors:
                t["floor"] = None
        tokens.append(t)
    return _save_tokens(db, session_id, state, tokens)


def place_token(
    db: DBSession,
    session_id: uuid.UUID,
    dm_email: str,
    token_id: str,
    x: float,
    y: float,
    keep_back: bool = False,
) -> TableStateRead:
    """Drop a token from the DM's tray onto the map that is showing (Plan 153).

    The players see it from the moment it lands, and not before, unless
    ``keep_back`` leaves it waiting on the map.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        token_id: The tray token.
        x: Where it lands, in image pixels.
        y: Where it lands, in image pixels.
        keep_back: Leave it on the DM's screens only.

    Returns:
        The refreshed TableStateRead.

    Raises:
        ValueError: If there is no map showing, or no such token in the tray.
        PermissionError: If the DM does not own the campaign.
    """
    session_service.get_session(db, session_id, dm_email)
    state = TableStateRepo.get_by_session(db, session_id)
    shown_map = (
        BattleMapRepo.get_by_id(db, state.active_map_id)
        if state is not None and state.active_map_id
        else None
    )
    if state is None or shown_map is None:
        raise ValueError("There is no map on the table.")
    tokens = [dict(t) for t in (state.tokens or [])]
    mine = next(
        (t for t in tokens if t.get("id") == token_id and t.get("stage") == table_stage.TRAY),
        None,
    )
    if mine is None:
        raise ValueError("That token is not in the tray.")
    if shown_map.width and shown_map.height:
        x = min(max(float(x), 0.0), float(shown_map.width))
        y = min(max(float(y), 0.0), float(shown_map.height))
    has_floors = bool(battle_map_service.floors_of(db, shown_map))
    mine["x"] = float(x)
    mine["y"] = float(y)
    mine["stage"] = table_stage.HELD if keep_back else None
    mine["floor"] = str(shown_map.id) if (keep_back or has_floors) else None
    return _save_tokens(db, session_id, state, tokens)


# Plan 111 — how tall a figure stands on the immersive table, in feet. The
# engine scales a model's bounding box to this, so a bought model and a
# Character Creator export stand right beside each other whatever their file
# says. Player-safe: a creature's size is public at any table.
_SIZE_HEIGHT_FT: dict[CreatureSize, float] = {
    CreatureSize.TINY: 1.5,
    CreatureSize.SMALL: 3.5,
    CreatureSize.MEDIUM: 6.0,
    CreatureSize.LARGE: 10.0,
    CreatureSize.HUGE: 16.0,
    CreatureSize.GARGANTUAN: 24.0,
}
_RACE_HEIGHT_FT: dict[str, float] = {
    "gnome": 3.5,
    "halfling": 3.0,
    "dwarf": 4.5,
    "goliath": 7.5,
    "dragonborn": 6.5,
    "orc": 6.3,
    "half-orc": 6.3,
    "bugbear": 7.0,
    "firbolg": 7.5,
    "kobold": 3.0,
    "goblin": 3.5,
    "fairy": 2.5,
}
_DEFAULT_HEIGHT_FT = 5.8


def height_ft_for_race(race: str | None) -> float:
    """Standing height for a PC of this race, in feet (Plan 111).

    Args:
        race: The character's race as typed on the sheet ("Rock Gnome").

    Returns:
        A height in feet; 5.8 for anything not in the table.
    """
    key = (race or "").strip().lower()
    for name, ft in _RACE_HEIGHT_FT.items():
        if name in key:
            return ft
    return _DEFAULT_HEIGHT_FT


def height_ft_for_size(size: CreatureSize | str | None) -> float:
    """Standing height for a creature of this size category, in feet (Plan 111).

    Args:
        size: A ``CreatureSize`` (or its value).

    Returns:
        A height in feet; Medium when unknown.
    """
    try:
        return _SIZE_HEIGHT_FT[CreatureSize(size)]
    except (ValueError, KeyError):
        return _SIZE_HEIGHT_FT[CreatureSize.MEDIUM]


def _relink_tokens(tokens: list[Token], combatants: list) -> None:
    """Point orphaned foe tokens at the combatants they were made from.

    Rolling initiative replaces the roster, and every row gets a new id — but
    the tokens the DM placed still carry the old ones, so glow, hits and
    figures all miss. A token whose reference no longer exists is matched
    to a live combatant by name instead ("Cultist" → "Cultist 1", the next
    such token → "Cultist 2"), and its reference is rewritten for this
    projection. PC tokens reference character ids, which never change.

    Args:
        tokens: The session's tokens, mutated in place.
        combatants: The live SessionCombatant rows.
    """
    by_id = {str(c.id): c for c in combatants}
    by_stem: dict[str, list] = {}
    for c in combatants:
        if not c.character_id:
            by_stem.setdefault(_stem(c.name), []).append(c)
    used: set[str] = set()
    for token in tokens:
        if token.kind == "pc" or not token.ref_id:
            continue
        if token.ref_id in by_id:
            used.add(token.ref_id)
            _take_name(token, by_id[token.ref_id])
            continue
        candidates = [c for c in by_stem.get(_stem(token.label), []) if str(c.id) not in used]
        if candidates:
            token.ref_id = str(candidates[0].id)
            used.add(token.ref_id)
            _take_name(token, candidates[0])


def _take_name(token: Token, combatant) -> None:
    """Give a foe token its tracker row's name when it only carries the stem.

    Three tokens placed as "Cultist" stand for rows named "Cultist 1/2/3";
    the DM cannot tell them apart on the table until they say which.
    A token whose label the DM changed to something else is left alone.

    Args:
        token: The token, mutated in place.
        combatant: The live row it stands for.
    """
    name = getattr(combatant, "name", None)
    if name and token.label != name and _stem(token.label) == _stem(name):
        token.label = name


def _resolve_figures(
    db: DBSession, tokens: list[Token], combatant_monster: dict[str, uuid.UUID | None]
) -> None:
    """Stamp each token's 3D figure from the row it stands for (Plan 111).

    A PC token carries its character's ``model_url`` and a height from its
    race; a monster token, its stat block's ``model_url`` (through the
    combatant it references, or failing that the stat block the token itself
    names, Plan 154) and a height from its size. Resolved on every build, like
    conditions, so a model set after the token was placed shows up on the next
    refresh. Tokens with nothing behind them stay bare. The token's own
    ``monster_id`` is blanked here: it is the DM's and never sent.

    Args:
        db: Active database session.
        tokens: The session's tokens, mutated in place.
        combatant_monster: combatant id → monster stat block id (or None).
    """
    monsters: dict[uuid.UUID, object] = {}
    for token in tokens:
        token.model_url = None
        token.model_height_ft = None
        named, token.monster_id = token.monster_id, None
        if token.kind == "pc" and token.ref_id:
            try:
                pc = CharacterRepo.get_by_id(db, uuid.UUID(token.ref_id))
            except ValueError:
                pc = None
            if pc is not None:
                token.model_url = pc.model_url
                token.model_height_ft = height_ft_for_race(pc.race)
        elif token.kind in ("monster", "custom"):
            monster_id = combatant_monster.get(token.ref_id) if token.ref_id else None
            if monster_id is None and named:
                try:
                    monster_id = uuid.UUID(named)
                except ValueError:
                    monster_id = None
            if monster_id is None:
                continue
            if monster_id not in monsters:
                monsters[monster_id] = MonsterRepo.get_by_id(db, monster_id)
            monster = monsters[monster_id]
            if monster is not None:
                token.model_url = monster.model_url
                token.model_height_ft = height_ft_for_size(monster.size)
                # Its art too, for the turn card and the order strip, unless the DM
                # gave the token a picture of its own.
                if not token.image_url and monster.image_url:
                    token.image_url = monster.image_url


def acting_pc_id(db: DBSession, session_id: uuid.UUID) -> uuid.UUID | None:
    """The character whose turn it is (Plan 149).

    Args:
        db: Active database session.
        session_id: UUID of the session.

    Returns:
        The character's id while a fight is running and the turn is a
        character's; ``None`` between fights and on anyone else's turn.
    """
    game_session = SessionRepo.get_by_id(db, session_id)
    if game_session is None or getattr(game_session, "combat_state", "idle") != "running":
        return None
    active_id = game_session.combat_active_combatant_id
    if active_id is None:
        return None
    for combatant in SessionCombatantRepo.list_for_session(db, session_id):
        if combatant.id == active_id:
            return combatant.character_id
    return None


def fight_running(db: DBSession, session_id: uuid.UUID) -> bool:
    """Whether a fight is running on this session's table (Plan 149).

    Args:
        db: Active database session.
        session_id: UUID of the session.

    Returns:
        True while combat is running.
    """
    game_session = SessionRepo.get_by_id(db, session_id)
    return game_session is not None and getattr(game_session, "combat_state", "idle") == "running"


def place_pc_token(
    db: DBSession, session_id: uuid.UUID, pc_id: uuid.UUID, x: float, y: float
) -> dict:
    """Put a character's own token at a point on the map that is showing (Plan 149).

    The one place a player-side move is written, whoever asked for it: the
    player's own link, or the shared screen on that character's turn. The
    caller has already decided the move is allowed.

    Args:
        db: Active database session.
        session_id: UUID of the session.
        pc_id: The character whose token moves.
        x: New x in image pixels.
        y: New y in image pixels.

    Returns:
        ``{"id", "x", "y"}`` of the moved token.

    Raises:
        ValueError: If the table is unset, the character has no token, or the
            token is on a floor that is not showing.
    """
    state = TableStateRepo.get_by_session(db, session_id)
    if state is None:
        raise ValueError("The table isn't set up yet.")
    tokens = [dict(t) for t in (state.tokens or [])]
    mine = next((t for t in tokens if t.get("ref_id") == str(pc_id)), None)
    if mine is None:
        raise ValueError("Your token isn't on the table yet — ask your DM to place the party.")
    # Plan 162 — a token the DM has set aside is off the board until they bring it back.
    if mine.get("aside"):
        raise ValueError("Your token is off the board right now.")
    shown = BattleMapRepo.get_by_id(db, state.active_map_id) if state.active_map_id else None
    # Plan 148 — a token on another floor isn't on the player's screen: it can't be moved blind.
    if mine.get("floor") and shown is not None:
        floors = {str(f.id) for f in battle_map_service.floors_of(db, shown)}
        if mine["floor"] in floors and mine["floor"] != str(state.active_map_id):
            raise ValueError("Your token isn't on this map right now.")
    # Never off the edge of the picture.
    if shown is not None and shown.width and shown.height:
        x = min(max(float(x), 0.0), float(shown.width))
        y = min(max(float(y), 0.0), float(shown.height))
    mine["x"] = float(x)
    mine["y"] = float(y)
    state.tokens = tokens
    TableStateRepo.save(db, state)
    publish_table_updated(session_id)
    return {"id": mine.get("id"), "x": mine["x"], "y": mine["y"]}


def move_acting_token(db: DBSession, session_id: uuid.UUID, x: float, y: float) -> dict:
    """Move whoever's turn it is, from the shared table screen (Plan 149).

    The table link is a capability: anyone holding it is at the table. What it
    may move is as narrow as a turn at a real table — the one character whose
    turn it is, while a fight is running. Nothing else, and nothing between
    fights.

    Args:
        db: Active database session.
        session_id: UUID of the session (the capability).
        x: New x in image pixels.
        y: New y in image pixels.

    Returns:
        ``{"id", "x", "y"}`` of the moved token.

    Raises:
        LookupError: If the session does not exist.
        PermissionError: If no fight is running, or the turn is not a character's.
        ValueError: If that character has no token on the map that is showing.
    """
    if SessionRepo.get_by_id(db, session_id) is None:
        raise LookupError("No such table.")
    pc_id = acting_pc_id(db, session_id)
    if pc_id is None:
        raise PermissionError("It isn't a character's turn.")
    return place_pc_token(db, session_id, pc_id, x, y)


def _walkable_floors(db: DBSession, battle_map: object) -> list[TableFloor]:
    """The floors of a map's board that are not hidden, in order (Plan 149).

    A hidden floor is left out entirely, so nothing a player's screen is sent
    says that it exists.

    Args:
        db: Active database session.
        battle_map: The floor that is showing.

    Returns:
        The floors the party can go to, the showing one included. Empty for a
        map without floors.
    """
    return [
        TableFloor(id=f.id, name=f.floor_name or f.name or "")
        for f in battle_map_service.floors_of(db, battle_map)
        if not f.floor_hidden
    ]


def party_to_floor(db: DBSession, session_id: uuid.UUID, floor_id: uuid.UUID) -> dict:
    """Take the party to another floor of the board that is showing (Plan 149).

    The whole table goes: the floor becomes the map every screen shows, and
    every character's token that stood on the old floor stands at the new
    floor's landing. Everyone else's tokens stay where they were. Only a floor
    the DM has not hidden can be reached, and only between fights: during a
    fight the map is the DM's to change.

    The caller has already decided who is asking.

    Args:
        db: Active database session.
        session_id: UUID of the session.
        floor_id: The floor to go to.

    Returns:
        ``{"floor_id", "moved"}``: the floor now showing and how many tokens went.

    Raises:
        LookupError: If the session does not exist.
        PermissionError: If a fight is running.
        ValueError: If no map is showing, or the floor is not one the party can reach.
    """
    if SessionRepo.get_by_id(db, session_id) is None:
        raise LookupError("No such table.")
    if fight_running(db, session_id):
        raise PermissionError("The DM changes floors during a fight.")
    state = TableStateRepo.get_by_session(db, session_id)
    shown = (
        BattleMapRepo.get_by_id(db, state.active_map_id)
        if state is not None and state.active_map_id
        else None
    )
    if state is None or shown is None:
        raise ValueError("There is no map on the table.")
    # One answer for "hidden", "another board's" and "no such floor", so a
    # refusal never confirms that a hidden floor exists.
    target = next((f for f in battle_map_service.floors_of(db, shown) if f.id == floor_id), None)
    if target is None or target.floor_hidden:
        raise ValueError("That floor can't be reached from here.")
    if target.id == shown.id:
        return {"floor_id": str(target.id), "moved": 0}

    moved = _stand_at_landing(state, shown, target, with_company=False)
    TableStateRepo.save(db, state)
    publish_table_updated(session_id)
    return {"floor_id": str(target.id), "moved": moved}


def _stand_at_landing(state: TableState, shown: object, target: object, with_company: bool) -> int:
    """Move the table to ``target`` and stand the party at its landing.

    Every character's token that stood on the floor being left arrives round the
    new floor's landing, a square apart. With ``with_company`` the tokens that
    walk with the party (neither a monster nor a light, and not one set up ahead)
    come too. Everyone else keeps the floor they are on. The state is changed in
    place and not saved.

    Args:
        state: The loaded table state row.
        shown: The floor the table is on.
        target: The floor to go to, on the same board.
        with_company: Whether the party's company comes along.

    Returns:
        How many tokens went.
    """
    landing = (target.scene or {}).get("landing") if isinstance(target.scene, dict) else None
    u, v = (landing[0], landing[1]) if isinstance(landing, (list, tuple)) else (0.5, 0.5)
    step = float(target.grid_size or 70)
    walks = ("pc", "custom") if with_company else ("pc",)
    tokens = [dict(t) for t in (state.tokens or [])]
    moved = 0
    for t in tokens:
        here = t.get("floor") in (None, str(shown.id))
        if t.get("kind") not in walks or not here or table_stage.staged(t):
            # Whoever isn't walking with the party keeps the floor they are on.
            if t.get("floor") is None:
                t["floor"] = str(shown.id)
            continue
        # The party arrives together, a square apart, round the landing.
        col, row = moved % 3 - 1, moved // 3
        t["x"] = min(max(u * target.width + col * step, 0.0), float(target.width))
        t["y"] = min(max(v * target.height + row * step, 0.0), float(target.height))
        t["floor"] = str(target.id)
        moved += 1
    state.tokens = tokens
    state.active_map_id = target.id
    return moved


def take_party_to_floor(
    db: DBSession, session_id: uuid.UUID, dm_email: str, floor_id: uuid.UUID
) -> TableStateRead:
    """The DM takes the party to another floor of the board that is showing.

    One action for "they go there": the floor becomes the map every screen
    shows, and the characters and their company who stood on the floor being
    left stand at the new floor's landing. Monsters, lights and anything set up
    ahead stay where they are. The DM may do this during a fight.

    Args:
        db: Active database session.
        session_id: UUID of the game session.
        dm_email: Email of the requesting DM.
        floor_id: The floor to go to.

    Returns:
        The refreshed TableStateRead.

    Raises:
        LookupError: If the session does not exist.
        PermissionError: If the DM does not own the campaign.
        ValueError: If no map is showing, the floor is on another board, or it
            has not been revealed yet.
    """
    try:
        session_service.get_session(db, session_id, dm_email)
    except ValueError as exc:
        raise LookupError(str(exc)) from exc
    state = TableStateRepo.get_by_session(db, session_id)
    shown = (
        BattleMapRepo.get_by_id(db, state.active_map_id)
        if state is not None and state.active_map_id
        else None
    )
    if state is None or shown is None:
        raise ValueError("There is no map on the table.")
    target = next((f for f in battle_map_service.floors_of(db, shown) if f.id == floor_id), None)
    if target is None:
        raise ValueError("That floor is not part of the map on the table.")
    if target.floor_hidden:
        raise ValueError("That floor is hidden. Reveal it before putting it on the table.")
    if target.id != shown.id:
        _stand_at_landing(state, shown, target, with_company=True)
        TableStateRepo.save(db, state)
        publish_table_updated(session_id)
    return TableStateRead.model_validate(state)


def _class_name(pc: object | None) -> str | None:
    """A character's class as plain text ("Fighter"), or None without one."""
    cls = getattr(pc, "character_class", None) if pc is not None else None
    if cls is None:
        return None
    return str(getattr(cls, "value", cls)) or None


def get_projection(db: DBSession, session_id: uuid.UUID) -> TableProjection:
    """Build the player-safe projection for the projector (NO auth).

    Resolves the active map, the revealed fog geometry (points only — unrevealed
    regions and all region names are omitted), tokens, darkness/title, and the
    turn glow derived from the running combat state. Foe HP never crosses this
    boundary; the initiative order and the party's own HP do (Plan 83).

    Args:
        db: Active database session.
        session_id: UUID of the game session (the capability secret).

    Returns:
        A TableProjection (empty-but-valid if no table state exists yet).
    """
    # Plan 85 — a dead link is a 404, not a forever-empty table.
    if SessionRepo.get_by_id(db, session_id) is None:
        raise ValueError(f"Session {session_id} not found.")
    state = TableStateRepo.get_by_session(db, session_id)

    table_map = None
    revealed_regions: list[list[list[float]]] = []
    tokens: list[Token] = []
    fog_on = False
    brush_reveals: list[dict[str, float]] = []
    darkness = 0.0
    title = ""
    weather: str | None = None
    lamp_glow: LampGlow | None = None
    look: str | None = None
    mark = False
    aside_label = ""
    revealed_exits: list[str] = []

    join_qr_on = False
    if state is not None:
        fog_on = state.fog_on
        brush_reveals = [dict(b) for b in (state.brush_reveals or [])]
        darkness = state.darkness
        title = state.title
        weather = state.weather
        aside_label = getattr(state, "aside_label", None) or ""
        join_qr_on = bool(getattr(state, "join_qr_on", False))
        revealed_exits = [
            i.split(":", 1)[1]
            for i in (state.revealed_region_ids or [])
            if isinstance(i, str) and i.startswith("exit:")
        ]
        # Plan 153 — a token the players have not been shown is not sent at all.
        tokens = [
            Token.model_validate(t) for t in (state.tokens or []) if not table_stage.staged(t)
        ]
        if state.active_map_id is not None:
            battle_map = BattleMapRepo.get_by_id(db, state.active_map_id)
            if battle_map is not None:
                # Plan 148 — tokens on another floor of this board stay there.
                elsewhere = {str(f.id) for f in battle_map_service.floors_of(db, battle_map)}
                if not battle_map.floor_hidden:
                    elsewhere.discard(str(battle_map.id))
                tokens = [t for t in tokens if t.floor not in elsewhere]
            # A hidden floor is refused as the active map; should one be found
            # here anyway, the table shows no map rather than that one.
            if battle_map is not None and not battle_map.floor_hidden:
                table_map = TableMap(
                    id=battle_map.id,
                    name=battle_map.name,
                    image_url=battle_map.image_url,
                    width=battle_map.width,
                    height=battle_map.height,
                    grid_size=battle_map.grid_size,
                    backdrop_url=battle_map.backdrop_url,
                    heightmap_url=battle_map.heightmap_url,
                    ground_url=battle_map.ground_url,
                    props=battle_map.props,
                    video_url=getattr(battle_map, "video_url", None),
                    grid_drawn=bool(battle_map.grid_drawn),
                    scene=battle_map.scene or None,
                    floors=_walkable_floors(db, battle_map),
                )
                # Plan 160 — only the light of the map that is showing, and only once lit.
                lit = (getattr(state, "lamp_glow", None) or {}).get(str(battle_map.id))
                if lit:
                    lamp_glow = LampGlow.model_validate(lit)
                # Plan 162 — how this map is drawn, and its lamp's mark. The DM's round
                # notes are in the same record and stay behind.
                dress = (getattr(state, "map_dress", None) or {}).get(str(battle_map.id))
                if dress:
                    look = dress.get("look") or None
                    mark = bool(dress.get("mark"))
                revealed_ids = set(state.revealed_region_ids or [])
                for region in battle_map.regions or []:
                    if region.get("id") in revealed_ids:
                        revealed_regions.append(region.get("points") or [])

    # Turn glow — computed independently of table state, but only while combat
    # is actually running (Plan 41 lifecycle), so nothing leaks between fights.
    active_ref: str | None = None
    defeated_refs: list[str] = []
    condition_by_ref: dict[str, list[str]] = {}
    game_session = SessionRepo.get_by_id(db, session_id)
    combat_running = (
        game_session is not None and getattr(game_session, "combat_state", "idle") == "running"
    )
    # Conditions flow whenever combatant rows exist — the DM marks poison
    # during setup or lulls too (Plan 69). Turn glow/defeat stay gated on a
    # RUNNING combat so nothing leaks between fights.
    initiative: list[InitiativeEntry] = []
    combat_round = int(getattr(game_session, "combat_round", 0) or 0) if game_session else 0
    combatant_monster: dict[str, uuid.UUID | None] = {}
    combatants = SessionCombatantRepo.list_for_session(db, session_id)
    # Plan 153 — nor is the row such a token stands for: no name in the order,
    # no glow, no "down" mark, until the DM shows it.
    if state is not None:
        unshown = table_stage.unshown_combatants(state.tokens or [], combatants)
        combatants = [c for c in combatants if str(c.id) not in unshown]
    _relink_tokens(tokens, combatants)
    pc_rows: dict[str, object] = {}

    def _pc_row(ref_id: str | None):
        """The character behind a PC ref, looked up once per projection."""
        if not ref_id:
            return None
        if ref_id not in pc_rows:
            try:
                pc_rows[ref_id] = CharacterRepo.get_by_id(db, uuid.UUID(ref_id))
            except ValueError:
                pc_rows[ref_id] = None
        return pc_rows[ref_id]

    for c in combatants:
        ref = str(c.character_id) if c.character_id else str(c.id)
        combatant_monster[str(c.id)] = c.monster_id
        if combat_running and c.defeated:
            defeated_refs.append(ref)
        if combat_running and c.id == game_session.combat_active_combatant_id:
            active_ref = ref
        if combat_running:
            is_pc = bool(c.character_id) or str(c.type).lower() == "pc"
            # Plan 128 — the TV's turn order shows a PC's picture or class crest.
            pc_row = _pc_row(str(c.character_id)) if c.character_id else None
            initiative.append(
                InitiativeEntry(
                    ref=ref,
                    name=c.name,
                    kind="pc" if is_pc else str(c.type).lower(),
                    active=c.id == game_session.combat_active_combatant_id,
                    defeated=bool(c.defeated),
                    hp_current=c.hp_current if is_pc else None,
                    hp_max=c.hp_max if is_pc else None,
                    conditions=list(c.conditions or []),
                    class_name=_class_name(pc_row),
                    image_url=getattr(pc_row, "portrait_url", None) if pc_row else None,
                )
            )
        if c.conditions:
            # Both keys: HUD tokens ref combatant ids, PC tokens ref
            # character ids (Plan 65).
            condition_by_ref[str(c.id)] = list(c.conditions)
            if c.character_id:
                condition_by_ref[str(c.character_id)] = list(c.conditions)

    # Token state FX (Plan 65) — overwrite live-state fields from combat
    # truth on every build so stale stored copies never leak through.
    for token in tokens:
        ref = token.ref_id or token.id
        token.conditions = condition_by_ref.get(ref, [])
        token.concentrating = None
        # Plan 148 — which floor is DM bookkeeping; every token left is on this one.
        token.floor = None
        # Plan 128 — the class crest stands in for a missing picture; never stored.
        token.class_name = None
        # Plan 162 — the DM's own tag on a token is for the DM's screens only.
        token.dm_tag = None
        if token.kind == "pc" and token.ref_id:
            pc = _pc_row(token.ref_id)
            if pc is not None:
                token.concentrating = bool(pc.concentration_on)
                token.class_name = _class_name(pc)

    _resolve_figures(db, tokens, combatant_monster)

    campaign_id = None
    if game_session is not None:
        adventure = AdventureRepo.get_by_id(db, game_session.adventure_id)
        if adventure is not None:
            campaign_id = adventure.campaign_id

    return TableProjection(
        session_id=session_id,
        campaign_id=campaign_id,
        join_qr_on=join_qr_on,
        map=table_map,
        fog_on=fog_on,
        revealed_regions=revealed_regions,
        brush_reveals=brush_reveals,
        revealed_exits=revealed_exits,
        tokens=tokens,
        darkness=darkness,
        title=title,
        weather=weather,
        lamp_glow=lamp_glow,
        look=look,
        mark=mark,
        aside_label=aside_label,
        active_token_ref=active_ref,
        defeated_refs=defeated_refs,
        combat_running=combat_running,
        round=combat_round if combat_running else 0,
        initiative=initiative,
        recent_rolls=recent_table_rolls(session_id),
    )
