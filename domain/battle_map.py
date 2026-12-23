"""BattleMap domain models — campaign-scoped battle-map library (Plan 42).

A BattleMap is one imported map image (Czepeku/Roll20 export, etc.) with
optional prep-authored fog **regions**: named polygons in image-pixel
coordinates the DM reveals one tap at a time during play. Regions are stored
as JSON on the row (they are display geometry read/written as a set, not
relational data).
"""

import uuid
from datetime import UTC, datetime
from typing import Any, Optional

from pydantic import BaseModel
from pydantic import Field as PydField
from pydantic import field_validator
from sqlalchemy import Column
from sqlalchemy.types import JSON
from sqlmodel import Field, SQLModel

from domain.map_scene import MapScene


class BattleMap(SQLModel, table=True):
    """One battle-map image in a campaign's library."""

    __tablename__ = "battle_maps"
    __table_args__ = {"extend_existing": True}

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    campaign_id: uuid.UUID = Field(foreign_key="campaigns.id", index=True)
    name: str = Field(min_length=1, max_length=120)
    image_url: str = Field(min_length=1, max_length=1000)
    # Native pixel dimensions of the image — the Table View uses them as the
    # SVG viewBox so all token/region coordinates are plain image pixels.
    width: int = Field(ge=1, le=20000)
    height: int = Field(ge=1, le=20000)
    # Optional square-grid size in pixels (Czepeku maps are typically 140–160
    # px/square). None = gridless; the view then hides the grid overlay.
    grid_size: Optional[int] = Field(default=None, ge=8, le=1000)
    # JSON list of fog regions: [{id, name, points: [[x,y], ...]}]. Points are
    # image-pixel coords. Authored at prep time; revealed live per-session.
    regions: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # 360° panorama wrapped around the 3D board (Plan 45). Generation was
    # removed in Plan 124; art already stored here still shows.
    backdrop_url: Optional[str] = Field(default=None, max_length=1000)
    # Grayscale height map — the 3D board displaces its terrain from it
    # (black = ground, white = tall features). Plan 45 Tier 3; stored maps only.
    heightmap_url: Optional[str] = Field(default=None, max_length=1000)
    # Productized diorama (Plan 46): the map repainted with tall features
    # removed, plus the upright prop sprites that replace them —
    # [{x, y, kind, url, h}] in image pixels / grid-unit heights.
    ground_url: Optional[str] = Field(default=None, max_length=1000)
    props: Optional[list] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Animated map surface (Plan 71): a looping MP4/WebM played under the
    # table layers. image_url stays the poster / thumbnail / fallback.
    video_url: Optional[str] = Field(default=None, max_length=1000)
    # Plan 93 — Obsidian vault path ("People/Auntie Sorrel"). DM-only: it is a
    # spoiler, so it never crosses a player-facing boundary (no /play payload,
    # no table projection) and renders on DM-private surfaces alone.
    # Plan 99 — small JPEG for pickers and grids. Rendering the full board
    # into a 200px box decodes tens of megapixels per card and stalls the HUD.
    thumb_url: Optional[str] = Field(default=None, max_length=1000)
    dm_note: Optional[str] = Field(default=None, max_length=300)
    # Plan 148 — a second picture of the same map that only the DM's own
    # screens draw (the same art with the DM's marks on it). Same size as
    # image_url so tokens stay put. DM-only: it never enters the table
    # projection or any /play payload.
    dm_image_url: Optional[str] = Field(default=None, max_length=1000)
    # Plan 148 — the grid is already drawn into the art, so no surface draws
    # its own lines over it. grid_size still sizes tokens and measures.
    grid_drawn: bool = Field(default=False)
    # Plan 149 — what the immersive table builds on the picture: raised
    # floors, ladders, a trunk, a canopy, lamps (domain/map_scene.py). It is
    # sent to every screen at the table, players included, so it must say
    # nothing the picture does not already show.
    scene: Optional[dict] = Field(default=None, sa_column=Column(JSON, nullable=True))
    # Plan 148 — floors. A board is a map plus the maps that name it here; each
    # floor is a whole map of its own (picture, grid, fog areas, DM picture).
    # None = this row is a board's first floor, or an ordinary single map.
    board_id: Optional[uuid.UUID] = Field(default=None, index=True)
    floor_order: int = Field(default=0)
    # What the DM's floor switcher calls this floor. On a first floor it also
    # marks the map as a board, so a board with one floor still shows its switcher.
    floor_name: Optional[str] = Field(default=None, max_length=80)
    # A hidden floor cannot be put on the table until the DM reveals it, so
    # nothing about it can reach a player before then.
    floor_hidden: bool = Field(default=False)
    created_at: datetime = Field(default_factory=lambda: datetime.now(UTC))


def _checked_scene(value: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Check scene data against MapScene and return it as it is stored.

    Args:
        value: The scene as sent, or None.

    Returns:
        The scene with defaults left out, or None for no scene (an empty one counts as none).
    """
    if value is None:
        return None
    return MapScene.model_validate(value).stored() or None


class FogRegion(BaseModel):
    """A named fog polygon in image-pixel coordinates."""

    id: str = PydField(min_length=1, max_length=40)
    name: str = PydField(default="", max_length=80)
    points: list[list[float]] = PydField(default_factory=list)


class BattleMapCreate(BaseModel):
    """Input schema for adding a map to the library."""

    name: str = PydField(min_length=1, max_length=120)
    image_url: str = PydField(min_length=1, max_length=1000)
    width: int = PydField(ge=1, le=20000)
    height: int = PydField(ge=1, le=20000)
    grid_size: Optional[int] = PydField(default=None, ge=8, le=1000)
    regions: list[FogRegion] = PydField(default_factory=list)
    video_url: Optional[str] = PydField(default=None, max_length=1000)
    thumb_url: Optional[str] = PydField(default=None, max_length=1000)
    dm_note: Optional[str] = PydField(default=None, max_length=300)
    # Plan 148 — see BattleMap. ``board_id`` makes the new map a floor of that
    # board; the service puts it last in the order.
    dm_image_url: Optional[str] = PydField(default=None, max_length=1000)
    grid_drawn: bool = False
    # Plan 149 — see BattleMap.scene. Checked against MapScene and stored trimmed.
    scene: Optional[dict[str, Any]] = None
    board_id: Optional[uuid.UUID] = None
    floor_name: Optional[str] = PydField(default=None, max_length=80)
    floor_hidden: bool = False

    @field_validator("scene")
    @classmethod
    def _scene_is_valid(cls, value: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        return _checked_scene(value)


class BattleMapUpdate(BaseModel):
    """Partial update for a battle map (rename, regrid, fog regions, art swaps)."""

    name: Optional[str] = PydField(default=None, min_length=1, max_length=120)
    # Re-point the map art (e.g. an orthographic regeneration) without losing
    # the row — sessions, tokens, and backdrop stay attached.
    image_url: Optional[str] = PydField(default=None, min_length=1, max_length=1000)
    # An art swap can change the aspect ratio (a landscape room repainted as a
    # portrait ship's deck). Without these the row keeps the old dimensions and
    # the board stretches the new art onto the old plane.
    width: Optional[int] = PydField(default=None, ge=1, le=20000)
    height: Optional[int] = PydField(default=None, ge=1, le=20000)
    grid_size: Optional[int] = PydField(default=None, ge=8, le=1000)
    regions: Optional[list[FogRegion]] = None
    backdrop_url: Optional[str] = PydField(default=None, max_length=1000)
    heightmap_url: Optional[str] = PydField(default=None, max_length=1000)
    ground_url: Optional[str] = PydField(default=None, max_length=1000)
    props: Optional[list[dict[str, Any]]] = None
    video_url: Optional[str] = PydField(default=None, max_length=1000)
    thumb_url: Optional[str] = PydField(default=None, max_length=1000)
    dm_note: Optional[str] = PydField(default=None, max_length=300)
    # Plan 148 — see BattleMap. A floor cannot change boards after it is made.
    dm_image_url: Optional[str] = PydField(default=None, max_length=1000)
    grid_drawn: Optional[bool] = None
    # Plan 149 — a whole new scene, or null to take the scene away.
    scene: Optional[dict[str, Any]] = None
    floor_order: Optional[int] = PydField(default=None, ge=0, le=999)
    floor_name: Optional[str] = PydField(default=None, max_length=80)
    floor_hidden: Optional[bool] = None

    @field_validator("scene")
    @classmethod
    def _scene_is_valid(cls, value: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        return _checked_scene(value)


class BattleMapRead(BaseModel):
    """Output schema for a battle map."""

    id: uuid.UUID
    campaign_id: uuid.UUID
    name: str
    image_url: str
    width: int
    height: int
    grid_size: Optional[int] = None
    regions: list[dict[str, Any]] = PydField(default_factory=list)
    backdrop_url: Optional[str] = None
    heightmap_url: Optional[str] = None
    ground_url: Optional[str] = None
    props: Optional[list[dict[str, Any]]] = None
    video_url: Optional[str] = None
    thumb_url: Optional[str] = None
    dm_note: Optional[str] = None
    dm_image_url: Optional[str] = None
    grid_drawn: bool = False
    scene: Optional[dict[str, Any]] = None
    board_id: Optional[uuid.UUID] = None
    floor_order: int = 0
    floor_name: Optional[str] = None
    floor_hidden: bool = False

    model_config = {"from_attributes": True}
