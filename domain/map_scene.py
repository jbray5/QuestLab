"""Scene data for a battle map: what the immersive table builds on top of the picture (Plan 149).

A battle map is a flat picture. The immersive table can stand things up on it: floors raised to
a height, ladders and bridges between them, a great trunk, a canopy overhead, lamps. This module
is the shape of that description. It lives on the ``battle_maps`` row as JSON and is sent to
every screen at the table, players included, so it must never say anything the picture does not
already show.

Positions are fractions of the picture (``u`` across, ``v`` down, both 0 to 1), so they hold at
any resolution. Heights and widths are in grid squares: one square is five feet.
"""

import json
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# One stored scene, as JSON text. Large enough for a traced map, small enough to ride a projection.
MAX_SCENE_BYTES = 48_000

Frac = Annotated[float, Field(ge=0.0, le=1.0)]
UV = tuple[Frac, Frac]
Colour = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
Weather = Literal["fireflies", "embers", "dust", "rain", "snow"]
Dress = Literal[
    "tavern",
    "armoury",
    "larder",
    "kitchen",
    "hall",
    "common",
    "garden",
    "commons",
    "quiet",
    "circle",
    "stones",
    "ring",
]


class _Part(BaseModel):
    """Base for every part of a scene: unknown keys are refused, not stored."""

    model_config = ConfigDict(extra="forbid")


class SceneDeck(_Part):
    """A raised floor: an outline on the picture, lifted ``h`` squares, the picture still on it."""

    pts: list[UV] = Field(min_length=3, max_length=64)
    h: float = Field(gt=0.0, le=12.0)
    # Timber posts under the corners. Off for a floor something else holds up.
    posts: bool = True
    # Grown out of the tree instead: living wood under it, running back into the great wall
    # when the map has one, or down to the floor when it has none.
    grown: bool = False
    # Hung instead: ropes from its edge up to this height, in squares.
    hang: Optional[float] = Field(default=None, gt=0.0, le=40.0)
    # What the floor is furnished as. Left out, it stands bare.
    dress: Optional[Dress] = None


class SceneSpan(_Part):
    """A way between heights: a ladder, a stair, or a bridge that arches over the ground."""

    kind: Literal["ladder", "stairs", "bridge"]
    # The centre line, end to end.
    pts: list[UV] = Field(min_length=2, max_length=32)
    # Width in squares.
    w: float = Field(default=1.0, ge=0.2, le=6.0)
    # Height at each end. Left out, each end takes the height of the floor under it.
    h0: Optional[float] = Field(default=None, ge=0.0, le=12.0)
    h1: Optional[float] = Field(default=None, ge=0.0, le=12.0)
    # A bridge only: how far its middle rises above the straight line between its ends.
    arch: float = Field(default=0.0, ge=0.0, le=6.0)
    # A bridge only: arched over with living wood, so it is walked through, not along.
    cover: bool = False


class SceneLimb(_Part):
    """A tapered length of bark along a line: a surface vein of a tree, or a bough in the air."""

    # Each point is [u, v] or [u, v, height of its centre in squares].
    pts: list[tuple[Frac, Frac] | tuple[Frac, Frac, Annotated[float, Field(ge=-2.0, le=40.0)]]] = (
        Field(min_length=2, max_length=24)
    )
    # Radius at the first point and at the last, in squares.
    r0: float = Field(ge=0.03, le=4.0)
    r1: Optional[float] = Field(default=None, ge=0.02, le=4.0)


class SceneTrunk(_Part):
    """A great tree trunk standing on the picture, hollow at the foot when it has a gap."""

    u: Frac
    v: Frac
    # Radius at head height and total height, in squares.
    r: float = Field(ge=0.2, le=8.0)
    h: float = Field(ge=1.0, le=40.0)
    # A doorway in the foot: which way it faces (degrees, 0 = down the picture, 90 = right)
    # and how wide (degrees) and tall (squares) it is.
    gap_at: Optional[float] = Field(default=None, ge=-360.0, le=360.0)
    gap_wide: float = Field(default=70.0, ge=10.0, le=200.0)
    gap_high: float = Field(default=2.0, ge=0.5, le=8.0)
    # How many great boughs leave the trunk near the top.
    boughs: int = Field(default=7, ge=0, le=16)


class SceneLamp(_Part):
    """A small warm light. It never casts a shadow."""

    u: Frac
    v: Frac
    # Height above the floor it stands over, in squares.
    y: float = Field(default=1.6, ge=0.0, le=30.0)
    colour: Optional[Colour] = None
    # A second colour it breathes between, and how many times the usual size it is.
    second: Optional[Colour] = None
    scale: float = Field(default=1.0, ge=0.5, le=4.0)
    # Hung from above on a cord, or standing on a post.
    hang: bool = True
    # Dark until the DM lights it at the table (Plan 160). The light it then burns with is the
    # DM's choice at that moment and is no part of the scene.
    unlit: bool = False
    # What it is made as: left out, the usual hung lantern. And how many small carved panels it
    # carries (a table may fill one of them in; which, and why, is no part of the scene).
    make: Optional[Literal["silver"]] = None
    marks: int = Field(default=0, ge=0, le=2)


class SceneRise(_Part):
    """Ground that stands higher (or lies lower) than the rest: a bank, a knoll, a cutting."""

    pts: list[UV] = Field(min_length=3, max_length=64)
    # How far it stands above the plain ground, in squares. Below zero it is a hollow.
    h: float = Field(ge=-4.0, le=12.0)
    # How wide the slope at its edge is, in squares: narrow is a scarp, wide is a gentle rise.
    slope: float = Field(default=1.5, ge=0.2, le=8.0)


class SceneTrack(_Part):
    """A road or path: trodden pale earth along a line, with nothing growing on it."""

    pts: list[UV] = Field(min_length=2, max_length=48)
    # Width in squares.
    w: float = Field(default=2.0, ge=0.5, le=8.0)


class SceneTree(_Part):
    """An ordinary tree standing on the map: a trunk that rises into the leaves overhead."""

    u: Frac
    v: Frac
    # Radius at head height and total height, in squares.
    r: float = Field(default=0.35, ge=0.12, le=1.5)
    h: float = Field(default=14.0, ge=4.0, le=40.0)


class SceneRock(_Part):
    """A boulder or a stone, set where the picture has one."""

    u: Frac
    v: Frac
    # Half its width, in squares.
    r: float = Field(default=0.5, ge=0.15, le=5.0)


class SceneFence(_Part):
    """A rough fence: a post at each point, lashed to the next with crossed poles."""

    pts: list[UV] = Field(min_length=2, max_length=32)
    # Height of the posts, in squares.
    h: float = Field(default=0.9, ge=0.4, le=2.5)


class SceneCanopy(_Part):
    """Leaves overhead, their shade on the ground, and what hangs and falls from them."""

    # Height of the lowest leaves, in squares.
    h: float = Field(default=9.0, ge=3.0, le=40.0)
    # How much of the sky the leaves cover, 0 to 1.
    cover: float = Field(default=0.55, ge=0.0, le=1.0)
    # Clearings: [u, v, radius in squares]. Fewer leaves hang over these.
    open: list[tuple[Frac, Frac, Annotated[float, Field(ge=0.5, le=40.0)]]] = Field(
        default_factory=list, max_length=12
    )
    # Hanging strands round the edge: how many, and how long in squares.
    strands: int = Field(default=0, ge=0, le=4000)
    strand_len: float = Field(default=4.0, ge=0.5, le=20.0)
    # The strands round the edge hang as one curtain, this far of the way to the ground (0 to 1).
    curtain: float = Field(default=0.0, ge=0.0, le=1.0)
    # Shafts of light through the gaps, and leaves drifting down.
    shafts: int = Field(default=0, ge=0, le=12)
    falling: int = Field(default=0, ge=0, le=400)
    leaf: Optional[Colour] = None


class SceneDoor(_Part):
    """A doorway through the great wall, at the point of the wall nearest ``u, v``."""

    u: Frac
    v: Frac
    # Width and height in squares.
    w: float = Field(default=1.6, ge=0.6, le=6.0)
    h: float = Field(default=2.2, ge=1.0, le=8.0)


class SceneHollow(_Part):
    """The inside of one great tree: a wall of living wood, and the room it holds.

    Left to itself the wall runs round the edge of the map, and the whole map is the room.
    Given a middle and a size it is a hall in the heart of the map, with doorways out to
    whatever the tree carries round it.
    """

    # The middle of the room, and its half-widths in squares. Left out, it fills the map.
    at: Optional[UV] = None
    rx: Optional[float] = Field(default=None, ge=2.0, le=60.0)
    rz: Optional[float] = Field(default=None, ge=2.0, le=60.0)
    # How high the wall stands, in squares, and how thick it is where it is cut.
    h: float = Field(default=18.0, ge=1.5, le=40.0)
    # How far above the ground its floor stands, in squares: a room up in the tree.
    up: float = Field(default=0.0, ge=0.0, le=20.0)
    thick: float = Field(default=0.0, ge=0.0, le=3.0)
    # 0 is a whole wall. Above it the wall is woven of great stems that cross, with the day
    # (and hanging leaves) between them: the higher, the more open.
    weave: float = Field(default=0.0, ge=0.0, le=1.0)
    # How square its plan is: 2 is an ellipse, higher fills the corners.
    corners: float = Field(default=3.6, ge=2.0, le=8.0)
    # Openings in the wall that let the daylight in.
    windows: int = Field(default=0, ge=0, le=24)
    doors: list[SceneDoor] = Field(default_factory=list, max_length=12)
    # Roofed: the sun does not reach the room, and its lamps burn all day.
    roof: bool = False
    # A floor of boards inside, and what the room is furnished as.
    boards: bool = False
    dress: Optional[Dress] = None


class SceneBedrock(_Part):
    """The rock a place is cut from: it stands where the plan says, walled at its edge.

    The plan covers the whole picture: one line of text for each row down it, one character
    for each cell across. A character is a hex digit, from 0 for open ground to f for rock.
    """

    rows: list[Annotated[str, Field(pattern=r"^[0-9a-f]{2,160}$")]] = Field(
        min_length=2, max_length=200
    )
    # How high the rock stands, in squares.
    h: float = Field(default=3.0, ge=0.5, le=12.0)
    # A roof over the open ground, this high at its highest, in squares. It shows from under
    # it and never from over it, so the table can always be looked down on.
    roof: Optional[float] = Field(default=None, ge=1.0, le=40.0)
    # The part of the picture that is roofed, as an outline. Left out, all of it is.
    under: list[UV] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def _plan_is_a_grid(self) -> "SceneBedrock":
        if len({len(row) for row in self.rows}) != 1:
            raise ValueError("every row of the plan is the same length")
        if self.roof is not None and self.roof < self.h:
            raise ValueError("the roof is at least as high as the rock")
        if 0 < len(self.under) < 3:
            raise ValueError("an outline has at least three points")
        return self


class SceneView(_Part):
    """A camera position: the point it looks at, and where it stands relative to that point."""

    at: UV
    eye: tuple[float, float, float]

    @field_validator("eye")
    @classmethod
    def _eye_in_reach(cls, v: tuple[float, float, float]) -> tuple[float, float, float]:
        if any(abs(c) > 200 for c in v) or v[1] < 0.2:
            raise ValueError("eye must be above the floor and within 200 squares")
        return v


class MapScene(_Part):
    """Everything the immersive table builds for one battle map."""

    # Daylight from one sun, or a dark place lit by its lamps.
    light: Literal["day", "torches"] = "day"
    sky: Optional[Colour] = None
    sun: Optional[Colour] = None
    haze: Optional[float] = Field(default=None, ge=0.0, le=0.2)
    weather: Optional[Weather] = None
    # What is in the air once the DM's darkness dial passes a third.
    evening_weather: Optional[Weather] = None
    # The part of the picture that is map: [u0, v0, u1, v1]. Outside it (a scan's paper margin,
    # a title) the picture fades into ground.
    edge: Optional[tuple[Frac, Frac, Frac, Frac]] = None
    ground: Optional[Colour] = None
    # The ground is the picture itself, or a built forest floor laid out from it.
    surface: Literal["picture", "built"] = "picture"
    # A point where the picture's own grid lines cross, so drawn lines can land on them.
    grid_at: Optional[UV] = None
    # Standing trees beyond the picture, to close the view.
    woods: int = Field(default=0, ge=0, le=120)
    # Open country: the lie of the land, the roads across it, and what stands on it.
    rises: list[SceneRise] = Field(default_factory=list, max_length=24)
    tracks: list[SceneTrack] = Field(default_factory=list, max_length=6)
    trees: list[SceneTree] = Field(default_factory=list, max_length=80)
    rocks: list[SceneRock] = Field(default_factory=list, max_length=60)
    fences: list[SceneFence] = Field(default_factory=list, max_length=12)
    decks: list[SceneDeck] = Field(default_factory=list, max_length=40)
    spans: list[SceneSpan] = Field(default_factory=list, max_length=40)
    limbs: list[SceneLimb] = Field(default_factory=list, max_length=80)
    trunks: list[SceneTrunk] = Field(default_factory=list, max_length=8)
    lamps: list[SceneLamp] = Field(default_factory=list, max_length=24)
    canopy: Optional[SceneCanopy] = None
    hollow: Optional[SceneHollow] = None
    bedrock: Optional[SceneBedrock] = None
    view: Optional[SceneView] = None
    views: dict[str, SceneView] = Field(default_factory=dict)
    # The camera comes down through the leaves when the map first opens.
    arrive: bool = False
    # Where the party stands when it walks in from another floor. The middle, left out.
    landing: Optional[UV] = None

    @field_validator("views")
    @classmethod
    def _views_named(cls, v: dict[str, SceneView]) -> dict[str, SceneView]:
        if len(v) > 16:
            raise ValueError("at most 16 named views")
        for name in v:
            if not (0 < len(name) <= 24) or not name.replace("-", "").replace("_", "").isalnum():
                raise ValueError("a view's name is letters, digits, - and _, up to 24")
        return v

    @model_validator(mode="after")
    def _edge_ordered_and_small(self) -> "MapScene":
        if self.edge and not (self.edge[0] < self.edge[2] and self.edge[1] < self.edge[3]):
            raise ValueError("edge is [u0, v0, u1, v1] with u0 < u1 and v0 < v1")
        size = len(json.dumps(self.model_dump(exclude_defaults=True), separators=(",", ":")))
        if size > MAX_SCENE_BYTES:
            raise ValueError(f"scene data is {size} bytes; the limit is {MAX_SCENE_BYTES}")
        return self

    def stored(self) -> dict:
        """The scene as it is kept on the row: plain JSON, defaults left out."""
        return self.model_dump(mode="json", exclude_defaults=True)
