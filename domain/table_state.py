"""TableState domain models — live projected battle-map state (Plan 42).

One TableState per session drives the full-screen Table View the remote group
sees on their projector. The DM mutates it from the Session HUD; changes fan
out over the ``table:{session_id}`` SSE topic. The player-facing projection
(``TableProjection``) is deliberately thin: it carries only revealed fog, token
positions, darkness, and which token is glowing — never HP, initiative, DM
notes, or the names of unrevealed regions.
"""

import uuid
from datetime import UTC, datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel
from pydantic import Field as PydField
from pydantic import field_validator
from sqlalchemy import Column
from sqlalchemy.types import JSON
from sqlmodel import Field, SQLModel


class TableState(SQLModel, table=True):
    """Live table-surface state for a session (1:1 with the session)."""

    __tablename__ = "table_states"
    __table_args__ = {"extend_existing": True}

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    session_id: uuid.UUID = Field(foreign_key="sessions.id", unique=True, index=True)
    active_map_id: Optional[uuid.UUID] = Field(default=None)
    # Master fog toggle. False = whole map visible; True = dark overlay with
    # holes cut at the revealed regions + brush circles.
    fog_on: bool = Field(default=False)
    # JSON list[str] of revealed BattleMap region ids.
    revealed_region_ids: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # JSON list of improv reveal circles: [{x, y, r}] in image-pixel coords.
    brush_reveals: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # JSON list of token dicts (see Token). Image-pixel coords.
    tokens: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Global dimming for atmosphere (the "lanterns die" clock). 0 = bright, 1 = near-black.
    darkness: float = Field(default=0.0, ge=0.0, le=1.0)
    # Ephemeral scene title card text ("" = none).
    title: str = Field(default="", max_length=120)
    # Synced weather preset for the 3D views (Plan 46): none|embers|
    # fireflies|rain|snow|dust. None = clear.
    weather: Optional[str] = Field(default=None, max_length=12)
    # DM-summoned join QR on the projector (Plan 69).
    join_qr_on: bool = Field(default=False)
    # Plan 113 — the maps tonight needs, as a JSON list of battle-map ids. The HUD
    # shows only these; staging a map puts it on the shelf.
    map_shelf: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Plan 160 — lamps the DM has lit, as a JSON object {battle map id: LampGlow}. A scene
    # lamp marked ``unlit`` is dark until its map has an entry here.
    lamp_glow: Optional[dict] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Plan 162 — what the DM has switched on for a map, as a JSON object
    # {battle map id: MapDress}: how the map is drawn, and the DM's own notes by round.
    map_dress: Optional[dict] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Plan 162 — the name over the tray of tokens set aside from the board. The DM types it.
    aside_label: Optional[str] = Field(default=None, max_length=24)
    updated_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


class LampGlow(BaseModel):
    """The light the DM has put in a map's unlit lamps (Plan 160).

    Nothing of it exists until the DM lights the lamp: the colours are chosen then,
    and are not part of the map's scene.
    """

    colour: str = PydField(pattern=r"^#[0-9a-fA-F]{6}$")
    # A second colour the lamp breathes between.
    second: Optional[str] = PydField(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    # How strongly it burns, against a lamp of its size left alone.
    bright: float = PydField(default=1.0, ge=0.2, le=2.0)


Look = Literal["lines"]


class MapDress(BaseModel):
    """What the DM has switched on for one map (Plan 162).

    ``look`` and ``mark`` change what every screen draws and ride the players'
    projection for the map that is showing. ``rounds`` is the DM's own: a short note for a
    round of a fight on this map, shown beside the round counter on the DM's screen only.
    """

    # None = the map as it is. "lines" = bright line art on black, from the same picture.
    look: Optional[Look] = None
    # A scene lamp's second carved mark is filled in.
    mark: bool = False
    rounds: dict[str, str] = PydField(default_factory=dict)

    @field_validator("rounds")
    @classmethod
    def _short_notes(cls, v: dict[str, str]) -> dict[str, str]:
        """Round numbers as keys, a few words each, and not many of them."""
        if len(v) > 20:
            raise ValueError("At most 20 round notes.")
        for key, text in v.items():
            if not key.isdigit() or not 1 <= int(key) <= 99:
                raise ValueError("A round note is keyed by its round number.")
            if len(text) > 24:
                raise ValueError("A round note is at most 24 characters.")
        return {str(int(k)): t for k, t in v.items() if t.strip()}


class Token(BaseModel):
    """A creature/marker token on the map, positioned in image-pixel coords."""

    id: str = PydField(min_length=1, max_length=40)
    kind: str = PydField(default="custom")  # "pc" | "monster" | "custom"
    # Links a token to a combatant for turn glow — a character_id or a
    # session_combatant id. Never carries stats, only identity.
    ref_id: Optional[str] = None
    label: str = PydField(default="", max_length=60)
    image_url: Optional[str] = None
    x: float = 0.0
    y: float = 0.0
    size: float = PydField(default=1.0, ge=0.25, le=10.0)  # in grid squares
    color: Optional[str] = PydField(default=None, max_length=20)
    # "card" (default portrait card) | "figure" (transparent minifig cut-out).
    style: Optional[str] = PydField(default=None, max_length=12)
    # Faction tag (Plan 72): "house", "cultists"… so a whole group can stand
    # down in one click when the fight is won by something other than HP.
    group: Optional[str] = PydField(default=None, max_length=40)
    # Live table state (Plan 65) — ALWAYS overwritten at projection-build
    # time from combat truth; stored copies are ignored. Player-safe: 5e
    # conditions are public information at a physical table.
    conditions: Optional[list[str]] = None
    concentrating: Optional[bool] = None
    # Plan 111 — the immersive table's figure, resolved at projection-build
    # time from the PC / monster row (never stored on the token): a rigged
    # .glb and the height it should stand, in feet.
    model_url: Optional[str] = None
    model_height_ft: Optional[float] = None
    # What is true of this creature beyond its hit points, as
    # short labels the DM types: "Large", "WIS 24", "hears music". The
    # combatant row cannot hold these (it only exists during a fight) and
    # the 5e condition list has no room for them, so they live here and
    # survive the whole session. Stored, never recomputed. Player-safe by
    # construction: the DM writes every word the table reads.
    effects: Optional[list[str]] = PydField(default=None, max_length=6)
    # Plan 128 — a PC token's class, resolved at projection-build time from
    # the character row (never stored), so the TV can draw its class crest
    # when the character has no picture. Player-safe: the class is on the
    # party roster anyway.
    class_name: Optional[str] = PydField(default=None, max_length=30)
    # Plan 148 — the floor this token stands on: the battle-map id of one floor
    # of a board. None = it goes wherever the table goes (every token before
    # floors, and every token on a map without them). The projection drops
    # tokens that stand on another floor and blanks this field on the rest.
    floor: Optional[str] = PydField(default=None, max_length=40)
    # Plan 153 — where this token waits before the players are shown it. None =
    # on the table like any other. "held" = standing on the map, on the DM's
    # screens only. "tray" = not on the map yet, kept in the DM's tray. A token
    # with a stage is left out of the projection altogether, and so is the row
    # it stands for in the turn order (services/table_stage.py). While it waits,
    # ``floor`` names the one map it was set up on.
    stage: Optional[str] = PydField(default=None, pattern="^(held|tray)$")
    # Plan 154 — the stat block this token stands for, set by the DM's side when
    # the token is made ahead of any fight. It gives the token its figure and
    # art before a combat row does. DM-side: the projection uses it and then
    # blanks it, so a player's screen never holds a stat block's id.
    monster_id: Optional[str] = PydField(default=None, max_length=40)
    # Plan 162 — a short tag the DM hangs on a token for their own eyes.
    # DM-side: the projection blanks it, so it never reaches a player's screen.
    dm_tag: Optional[str] = PydField(default=None, max_length=32)
    # Plan 162 — set aside: off the board, and listed in a small tray every screen shows
    # under the name the DM gave it. One click sends a token there, one brings it back.
    aside: Optional[bool] = None


class TokensShown(BaseModel):
    """Which waiting tokens the DM is showing the players (Plan 153).

    With neither field, every token standing on the map that is showing.
    """

    ids: Optional[list[str]] = PydField(default=None, max_length=200)
    group: Optional[str] = PydField(default=None, max_length=40)


class TokenPlaced(BaseModel):
    """A token from the DM's tray, dropped onto the map that is showing (Plan 153)."""

    id: str = PydField(min_length=1, max_length=40)
    x: float = PydField(ge=0, le=50000)
    y: float = PydField(ge=0, le=50000)
    # True keeps it on the DM's screens only after it lands.
    keep_back: bool = False


class TableStateUpdate(BaseModel):
    """Partial update applied by the DM console. exclude_unset semantics.

    ``active_map_id`` may be sent explicitly as null to clear the map.
    """

    active_map_id: Optional[uuid.UUID] = None
    fog_on: Optional[bool] = None
    revealed_region_ids: Optional[list[str]] = None
    brush_reveals: Optional[list[dict[str, float]]] = None
    tokens: Optional[list[Token]] = None
    darkness: Optional[float] = PydField(default=None, ge=0.0, le=1.0)
    title: Optional[str] = PydField(default=None, max_length=120)
    weather: Optional[str] = PydField(default=None, max_length=12)
    join_qr_on: Optional[bool] = None
    map_shelf: Optional[list[str]] = PydField(default=None, max_length=60)
    # Plan 160 — light the unlit lamps of the map on the table; null puts them out.
    lamp_glow: Optional[LampGlow] = None
    # Plan 162 — these three change the map the table is showing, and only that one.
    # How it is drawn; null puts it back as it is.
    look: Optional[Look] = None
    # A scene lamp's second carved mark, filled in or not.
    mark: Optional[bool] = None
    # The DM's own notes by round for a fight on this map ({"3": "+2"}); {} clears them.
    round_notes: Optional[dict[str, str]] = None
    # Plan 162 — the name over the tray of tokens set aside.
    aside_label: Optional[str] = PydField(default=None, max_length=24)


class TableFloor(BaseModel):
    """One floor the party can go to from the map that is showing (Plan 149).

    Only floors the DM has not hidden are ever listed: a hidden floor is not
    in the list at all, with or without a flag.
    """

    id: uuid.UUID
    name: str = ""


class TableMap(BaseModel):
    """Resolved active-map summary embedded in the projection."""

    id: uuid.UUID
    # Player-safe: scene titles already announce the room; the name lets the
    # player view enable per-map dressing (the DECK sea, Plan 59).
    name: str = ""
    image_url: str
    width: int
    height: int
    grid_size: Optional[int] = None
    backdrop_url: Optional[str] = None
    heightmap_url: Optional[str] = None
    ground_url: Optional[str] = None
    props: Optional[list] = None
    # Animated map surface (Plan 71) — projector plays it under the layers.
    video_url: Optional[str] = None
    # Plan 148 — the grid is drawn into the art; draw no lines over it.
    grid_drawn: bool = False
    # Plan 149 — what the immersive table builds on the picture (domain/map_scene.py).
    scene: Optional[dict] = None
    # Plan 149 — the floors of this board the party can walk to, this one
    # included, in order. Empty for a map without floors.
    floors: list[TableFloor] = PydField(default_factory=list)


class InitiativeEntry(BaseModel):
    """One row of the player-facing initiative order (Plan 83).

    The party's HP is shown (players can see each other's sheets anyway). Foes
    carry no numbers at all — a name, whose turn it is, whether they're down.
    """

    ref: str
    name: str
    kind: str = "monster"
    active: bool = False
    defeated: bool = False
    hp_current: Optional[int] = None
    hp_max: Optional[int] = None
    conditions: list[str] = PydField(default_factory=list)
    # Plan 128 — the TV's turn order draws a PC's picture, or its class crest
    # when it has none. Foes carry neither.
    class_name: Optional[str] = None
    image_url: Optional[str] = None


class PlayerTokenMove(BaseModel):
    """A player dragging their own token on the remote table (Plan 83)."""

    session_id: uuid.UUID
    x: float = PydField(ge=0, le=50000)
    y: float = PydField(ge=0, le=50000)


class PlayerFloorChange(BaseModel):
    """A player taking the party to another floor, from their own link (Plan 149)."""

    session_id: uuid.UUID
    floor_id: uuid.UUID


class FloorChange(BaseModel):
    """The party going to another floor, asked for at the shared table screen (Plan 149)."""

    floor_id: uuid.UUID


class TurnTokenMove(BaseModel):
    """Whoever's turn it is, moved from the shared table screen (Plan 149)."""

    x: float = PydField(ge=0, le=50000)
    y: float = PydField(ge=0, le=50000)


class TableProjection(BaseModel):
    """Player-safe table surface — everything the projector needs, nothing else."""

    session_id: uuid.UUID
    # Campaign scope for the projector's join-QR (Plan 63). A UUID only —
    # same capability trust model as every /play URL.
    campaign_id: Optional[uuid.UUID] = None
    # DM summoned the join QR onto the projector (Plan 69).
    join_qr_on: bool = False
    map: Optional[TableMap] = None
    fog_on: bool = False
    # Revealed region polygons (points only — unrevealed regions and all region
    # NAMES are omitted so the map can't be scried ahead).
    revealed_regions: list[list[list[float]]] = PydField(default_factory=list)
    brush_reveals: list[dict[str, float]] = PydField(default_factory=list)
    # Plan 112 — exits the DM has revealed ("exit:<key>" entries of
    # revealed_region_ids, keys only). A hidden hatch stays unbuilt until named here.
    revealed_exits: list[str] = PydField(default_factory=list)
    tokens: list[Token] = PydField(default_factory=list)
    darkness: float = 0.0
    title: str = ""
    weather: Optional[str] = None
    # Plan 160 — the light in this map's unlit lamps, once the DM has lit them. Null until then.
    lamp_glow: Optional[LampGlow] = None
    # Plan 162 — how the showing map is drawn ("lines"), and whether its lamp's mark is filled.
    look: Optional[Look] = None
    mark: bool = False
    # Plan 162 — the name over the tray of tokens set aside (the tokens carry ``aside``).
    aside_label: str = ""
    # Turn glow: ref_id of the active combatant's token, plus defeated tokens
    # to dim. Resolved from the running combat state; no HP ever crosses.
    active_token_ref: Optional[str] = None
    defeated_refs: list[str] = PydField(default_factory=list)
    # Plan 83 — the remote-player window: order, whose turn, the party's HP.
    combat_running: bool = False
    round: int = 0
    initiative: list[InitiativeEntry] = PydField(default_factory=list)
    # Plan 85 — the last rolls, so a refreshed or late window has a log.
    recent_rolls: list[dict[str, Any]] = PydField(default_factory=list)


class TableStateRead(BaseModel):
    """DM-side raw read of the table state (for the console)."""

    session_id: uuid.UUID
    active_map_id: Optional[uuid.UUID] = None
    fog_on: bool = False
    revealed_region_ids: list[str] = PydField(default_factory=list)
    brush_reveals: list[dict[str, float]] = PydField(default_factory=list)
    tokens: list[dict[str, Any]] = PydField(default_factory=list)
    darkness: float = 0.0
    title: str = ""
    weather: Optional[str] = None
    join_qr_on: bool = False
    map_shelf: list[str] = PydField(default_factory=list)
    # Plan 160 — lamps lit so far, by battle map id.
    lamp_glow: dict[str, LampGlow] = PydField(default_factory=dict)
    # Plan 162 — what is switched on for each map, by battle map id, and the tray's name.
    map_dress: dict[str, MapDress] = PydField(default_factory=dict)
    aside_label: Optional[str] = None

    model_config = {"from_attributes": True}

    @field_validator("lamp_glow", "map_dress", mode="before")
    @classmethod
    def _none_to_dict(cls, v: object) -> object:
        """Coerce the nullable JSON column to an empty object."""
        return {} if v is None else v

    @field_validator("revealed_region_ids", "brush_reveals", "tokens", "map_shelf", mode="before")
    @classmethod
    def _none_to_list(cls, v: object) -> object:
        """Coerce nullable JSON columns to empty lists (DB default is NULL)."""
        return [] if v is None else v
