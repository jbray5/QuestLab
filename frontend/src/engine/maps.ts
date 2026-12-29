import * as THREE from "three";

/**
 * What the engine needs to know about a map (Plan 108, third pass).
 *
 * The first pass hardcoded one tavern. Justin: "Let's go this route. Let me
 * see you do this with Restwater." So the scene is data now: every map is a
 * definition — its picture, its size in cells, its walls, its lights, what
 * stands in it — and the engine renders whichever one it is handed. This is
 * the seed of Milestone 4, where the DM makes these in the map builder and
 * they live on the battle map row instead of in a file.
 *
 * Coordinates are normalized to the picture (u across, v down) so they hold
 * at any resolution. One world unit is one grid cell — five feet.
 */

/** A wall: [u0, v0, u1, v1]. A gap between two segments is a doorway. */
export type Seg = [number, number, number, number];

/** A placed model: which one, where, turned how far, lifted how high, scaled, hung upside down. */
export interface Piece {
  model: string;
  u: number;
  v: number;
  rot?: number;
  y?: number;
  scale?: number;
  /** Hung from above — roots through a cave roof. */
  flip?: boolean;
  /** For a built piece (`built:column`, `built:banner`, `built:throne`, `built:dome`, `built:chalk`): its colour and its height in units. */
  tint?: string;
  h?: number;
}

/**
 * A raised floor: a rectangle of the picture standing `h` units above the rest,
 * with a stone riser beneath it. Where the painting already shows a flight of
 * stairs, put a platform above it and the figures on top stand right.
 */
export interface Platform {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** Height in world units; one unit is one cell, five feet. */
  h: number;
}

/** A pool of water: centre and radii, all as fractions of the picture. */
export interface Pool {
  u: number;
  v: number;
  rx: number;
  ry: number;
  /** A hot spring has a stone rim and steam; the sea has neither. */
  rim?: boolean;
  steam?: boolean;
  color?: string;
  glow?: string;
}

/** Someone who lives here — a patron at the bar, a bartender. Stands still, faces one way, never fights. */
export interface Person {
  model: string;
  u: number;
  v: number;
  /** Which way they face, radians about up; 0 faces down the picture. */
  rot?: number;
  heightFt?: number;
  /** Seconds into the idle, so a row of them do not breathe in step. */
  phase?: number;
  /** How they rest: standing (the default) or seated — on a chair or a throne placed under them. */
  pose?: "sit";
  /** A name, for what it is entitled to wear (a crown, ears). */
  name?: string;
  /** Extra lift above the floor beneath them — a seat, a step. */
  y?: number;
}

/**
 * A raised floor with any outline (Plan 149): the picture's own shape, lifted.
 * `pts` are picture fractions, in order round the outline.
 */
export interface Deck {
  pts: [number, number][];
  /** Height in world units. */
  h: number;
  /** Timber posts under the corners. */
  posts?: boolean;
  /** Grown out of the tree: living wood under it, back into the great wall or down to the floor. */
  grown?: boolean;
  /** Hung instead: ropes from its edge up to this height. */
  hang?: number;
  /** What the floor is furnished as. */
  dress?: Dress;
}

/** The ways a raised floor can be furnished (Plan 149). */
export const DRESSES = ["tavern", "armoury", "larder", "kitchen", "hall", "common", "garden", "commons", "quiet", "circle", "stones", "ring"] as const;
export type Dress = (typeof DRESSES)[number];

/** A way between heights (Plan 149): its centre line, its width, and the height at each end. */
export interface Span {
  kind: "ladder" | "stairs" | "bridge";
  pts: [number, number][];
  /** Width in world units. */
  w: number;
  h0: number;
  h1: number;
  /** A bridge: how far its middle rises above the line between its ends. */
  arch: number;
  /** A bridge arched over with living wood: walked through, not along. */
  cover?: boolean;
}

/**
 * A limb (Plan 149): a tapered length of bark along a line of points. Lying on
 * the ground it is a great surface vein of the tree; lifted, it is a bough.
 * Each point is [u, v, height of its centre].
 */
export interface Limb {
  pts: [number, number, number][];
  /** Radius at the first point and at the last, in world units. */
  r0: number;
  r1: number;
}

/** A great trunk standing on the picture (Plan 149). */
export interface Trunk {
  u: number;
  v: number;
  /** Radius at head height, and total height, in world units. */
  r: number;
  h: number;
  /** A doorway in the foot: where it faces (radians; 0 is down the picture), how wide, how tall. */
  gapAt?: number;
  gapWide: number;
  gapHigh: number;
  boughs: number;
}

/** Ground that stands higher (or lies lower) than the rest (Plan 152): a bank, a knoll, a cutting. */
export interface Rise {
  pts: [number, number][];
  /** How far it stands above the plain ground, in world units. Below zero it is a hollow. */
  h: number;
  /** How wide the slope at its edge is, in world units. */
  slope: number;
}

/** A road or path (Plan 152): its centre line and its width in world units. */
export interface Track {
  pts: [number, number][];
  w: number;
}

/** An ordinary tree standing on the map (Plan 152): radius at head height and total height, in world units. */
export interface Tree {
  u: number;
  v: number;
  r: number;
  h: number;
}

/** A boulder or a stone (Plan 152): where it sits and half its width, in world units. */
export interface Rock {
  u: number;
  v: number;
  r: number;
}

/** A rough fence (Plan 152): a post at each point, and how tall the posts are. */
export interface Fence {
  pts: [number, number][];
  h: number;
}

/** A small warm light that never casts a shadow (Plan 149). */
export interface Lamp {
  u: number;
  v: number;
  /** Height above the floor it stands over. */
  y: number;
  colour?: string;
  /** A second colour it breathes between. */
  second?: string;
  scale: number;
  hang: boolean;
  /** Dark until the DM lights it at the table (Plan 160). */
  unlit?: boolean;
  /** What it is made as; left out, the usual hung lantern (Plan 162). */
  make?: "silver";
  /** How many small carved panels it carries. */
  marks?: number;
}

/** The light the DM has put in a map's unlit lamps (Plan 160). */
export interface LampLight {
  colour: string;
  second?: string | null;
  bright?: number;
}

/**
 * The inside of one great tree (Plan 149): a wall of living wood and the room
 * it holds. With no middle given the wall runs round the edge of the map;
 * given one it is a hall in the heart of the map, with doorways out.
 */
export interface Hollow {
  at?: [number, number];
  /** Half-widths of the room, in world units. */
  rx?: number;
  rz?: number;
  /** How high the wall stands, and how thick it is where it is cut. */
  h: number;
  /** How far above the ground its floor stands. */
  up: number;
  thick: number;
  /** 0 a whole wall; above it, a wall woven of crossing stems with gaps between. */
  weave: number;
  /** How square its plan is: 2 is an ellipse, higher fills the corners. */
  corners: number;
  /** Openings that let the daylight in. */
  windows: number;
  doors: { u: number; v: number; w: number; h: number }[];
  /** The sun does not reach the room, and its lamps burn all day. */
  roof: boolean;
  /** A floor of boards inside. */
  boards: boolean;
  dress?: Dress;
}

/** Leaves overhead, and what hangs and falls from them (Plan 149). */
export interface Canopy {
  h: number;
  cover: number;
  /** Clearings, as [u, v, radius in world units]. */
  open: [number, number, number][];
  strands: number;
  strandLen: number;
  /** The strands round the edge hang as one curtain, this far of the way to the ground (0 to 1). */
  curtain: number;
  shafts: number;
  falling: number;
  leaf?: string;
}

/**
 * The rock a place is cut from (Plan 156): a plan of where it stands, laid over the whole
 * picture, with a wall at its edge and, when it has one, a roof over the open ground.
 */
export interface Bedrock {
  /** The plan's size in cells, and how much rock is in each (0 open, 1 solid), row by row. */
  cols: number;
  rows: number;
  cells: Float32Array;
  /** How high the rock stands, in world units. */
  h: number;
  /** The roof's height at its highest. Left out, the place is open to the sky. */
  roof?: number;
  /** The part of the picture that is roofed, as an outline. Left out, all of it is. */
  under?: [number, number][];
}

export interface MapDef {
  id: string;
  name: string;
  /** The battle maps in the catalog this definition is the scene for (Plan 109). */
  battleMapIds?: string[];
  /** The painted picture, when there is one. A place with no picture is built only. */
  url?: string;
  /** Render the picture as the floor — a map with no scene data yet (Plan 109). */
  painted?: boolean;
  /** Torches unless said otherwise; "day" is a lit outdoor rig for a painted map. */
  light?: "torches" | "day";
  /** Size in cells. */
  w: number;
  h: number;
  walls: Seg[];
  /** Underground: everything beyond the outermost walls is rock, not floor. */
  solid?: boolean;
  /** What the walls are made of, and how tall. Brick and ten feet unless said otherwise. */
  wall?: { material: "wall" | "planks" | "rock" | "bamboo" | "sandstone" | "marble"; height: number; tint: string };
  /** What the built floor is, under any boards. Cobbles unless said otherwise. */
  ground?: "floor" | "dirt" | "sand";
  /** The night sky's colour (background and haze), and the moon's (the sky light). */
  sky?: string;
  moon?: string;
  /** Weather in the air when the table sets none. */
  weather?: "fireflies" | "embers" | "dust" | "rain" | "snow";
  /** The people who live here. */
  people?: Person[];
  /** How thick the air is. The default is a night outdoors; a cave is thicker. */
  fog?: number;
  /** Open fires: a red, flickering light with embers under it. Pair with a fire-pit model. */
  fires?: [number, number][];
  /**
   * [u, v, castsShadow, kind?, color?]. A sconce hangs on a wall (the default);
   * a post stands on its own, like a lantern beside a pool. Torchlight unless
   * a colour says otherwise. Point-light shadows cost six renders each —
   * budget three.
   */
  /** u, v, casts a shadow, kind (a wall sconce, a lantern on a post, a candle on a table), colour. */
  torches: [number, number, boolean, ("sconce" | "post" | "candle")?, string?][];
  props: Piece[];
  /** Built scene: where boards lie over the cobbles, as [u0, v0, u1, v1]. */
  planks?: Seg[];
  hearth?: [number, number];
  bar?: [number, number];
  pools?: Pool[];
  /** Stone basins with water in them — a fountain, a well. Radius in cells. */
  basins?: { u: number; v: number; r: number }[];
  /** Raised floors, lowest first. A point inside several stands on the highest. */
  platforms?: Platform[];
  /** Ways off this map: a trapdoor and ladder down, a ladder up. `to` names another map, once it exists. */
  /** A wet floor: the ground plane reflects the room (one extra render; off in Fast mode). */
  wet?: boolean;
  /** Ways out. A `hidden` exit is not built until the table says the players found it. */
  exits?: { u: number; v: number; label: string; to?: string; kind?: "down" | "up"; hidden?: boolean }[];
  /** Where the camera looks first, and where it stands relative to that. */
  look: [number, number];
  eye: [number, number, number];
  /** Named camera presets: ?look=<name>. */
  looks?: Record<string, { at: [number, number]; eye: [number, number, number] }>;
  /** Where the character starts. */
  start: [number, number];
  /**
   * Plan 149 — scene data that came with the battle map, not from a file here.
   * Figures stand exactly where their tokens are (`free`): a map with its grid
   * drawn in is not aligned to the engine's cells.
   */
  free?: boolean;
  /** What the ground is: the picture itself, or a built forest floor with the picture as its plan. */
  surface?: "picture" | "built";
  /** A point where the picture's own grid lines cross, so drawn lines can land on them. */
  gridAt?: [number, number];
  decks?: Deck[];
  spans?: Span[];
  limbs?: Limb[];
  trunks?: Trunk[];
  /** Open country (Plan 152): the lie of the land, the roads across it, and what stands on it. */
  rises?: Rise[];
  tracks?: Track[];
  trees?: Tree[];
  rocks?: Rock[];
  fences?: Fence[];
  lamps?: Lamp[];
  canopy?: Canopy;
  hollow?: Hollow;
  bedrock?: Bedrock;
  /** The part of the picture that is map, [u0, v0, u1, v1]; outside it the picture fades into ground. */
  edge?: [number, number, number, number];
  groundTint?: string;
  /** Standing trees beyond the picture. */
  woods?: number;
  /** The sun's colour on a day map. */
  sun?: string;
  /** What is in the air once the darkness dial passes a third. */
  eveningWeather?: MapDef["weather"];
  /** The darkness dial turns the day to moonlight, rather than only dimming it. */
  dusk?: boolean;
  /** The camera comes down through the leaves when the map first opens. */
  arrive?: boolean;
  /** Where a party coming from another floor arrives, as a picture point. */
  landing?: [number, number];
}

/** A place the sky does not reach (Plan 164): one lit by its lamps alone, or one roofed with rock. */
export function underground(m: MapDef): boolean {
  return m.light === "torches" || !!m.bedrock?.roof;
}

/** Is a picture point inside an outline? (Even-odd; the outline closes itself.) */
export function insideOutline(pts: [number, number][], u: number, v: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ui, vi] = pts[i];
    const [uj, vj] = pts[j];
    if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
  }
  return inside;
}

/**
 * Where a world point falls along a span: how far along (0 to 1) and how far
 * to the side, in world units. Null when the span has no length.
 */
export function alongSpan(m: MapDef, s: Span, x: number, z: number): { t: number; off: number } | null {
  let total = 0;
  const pts = s.pts.map(([u, v]) => toWorld(m, u, v));
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (total < 1e-6) return null;
  let best: { t: number; off: number } | null = null;
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const k = clamp(((x - ax) * dx + (z - az) * dz) / (len * len), 0, 1);
    const off = Math.hypot(x - (ax + dx * k), z - (az + dz * k));
    if (!best || off < best.off) best = { t: (run + len * k) / total, off };
    run += len;
  }
  return best;
}

/** How high a span stands at a point along it. */
export function spanHeight(s: Span, t: number): number {
  return s.h0 + (s.h1 - s.h0) * t + s.arch * Math.sin(Math.PI * t);
}

/** How far inside an outline a world point is, in world units: above zero inside, below zero outside. */
function insideBy(m: MapDef, pts: [number, number][], x: number, z: number): number {
  let near = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, az] = toWorld(m, pts[i][0], pts[i][1]);
    const [bx, bz] = toWorld(m, pts[j][0], pts[j][1]);
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
    // A side that runs along the picture's own edge is not a side of the rise: the land carries on past it.
    const [pu, pv] = pts[i];
    const [qu, qv] = pts[j];
    if ((pu === qu && (pu === 0 || pu === 1)) || (pv === qv && (pv === 0 || pv === 1))) continue;
    const dx = bx - ax;
    const dz = bz - az;
    const k = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    near = Math.min(near, Math.hypot(x - (ax + dx * k), z - (az + dz * k)));
  }
  return inside ? near : -near;
}

/** The lie of the land at a world point, worked out from the map's rises. */
function landFrom(m: MapDef, x: number, z: number): number {
  let up = 0;
  let down = 0;
  for (const r of m.rises ?? []) {
    const k = clamp((insideBy(m, r.pts, x, z) + r.slope / 2) / r.slope, 0, 1);
    const y = r.h * k * k * (3 - 2 * k);
    if (y > up) up = y;
    if (y < down) down = y;
  }
  return up + down;
}

/** Samples of the land per world unit, each way. */
const LAND_PER_UNIT = 4;
/** Samples on the picture's very edge are asked a hair inside it, so they still count as inside an outline that ends there. */
const EDGE_IN = 0.9995;
const LANDS = new WeakMap<MapDef, { nx: number; nz: number; y: Float32Array }>();

/**
 * How high the bare ground is at a point on the picture, in world units (Plan 152).
 *
 * Zero on a map with no rises. Read from a grid worked out once for the map, so it can be
 * asked for every blade of grass. Beyond the picture the land carries on at its edge's height.
 */
export function landAt(m: MapDef, u: number, v: number): number {
  if (!m.rises?.length) return 0;
  let grid = LANDS.get(m);
  if (!grid) {
    const nx = Math.max(2, Math.round(m.w * LAND_PER_UNIT) + 1);
    const nz = Math.max(2, Math.round(m.h * LAND_PER_UNIT) + 1);
    const y = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) y[j * nx + i] = landFrom(m, (i / (nx - 1) - 0.5) * m.w * EDGE_IN, (j / (nz - 1) - 0.5) * m.h * EDGE_IN);
    grid = { nx, nz, y };
    LANDS.set(m, grid);
  }
  // Past the picture's edge the land settles back to the plain, a few squares out.
  const out = Math.hypot(Math.max(0, Math.abs(u - 0.5) - 0.5) * m.w, Math.max(0, Math.abs(v - 0.5) - 0.5) * m.h);
  const settle = out <= 4 ? 1 : out >= 22 ? 0 : 1 - ((out - 4) / 18) ** 2 * (3 - (2 * (out - 4)) / 18);
  const fx = clamp(u, 0, 1) * (grid.nx - 1);
  const fz = clamp(v, 0, 1) * (grid.nz - 1);
  const i = Math.min(grid.nx - 2, Math.floor(fx));
  const j = Math.min(grid.nz - 2, Math.floor(fz));
  const a = fx - i;
  const b = fz - j;
  const at = (ii: number, jj: number) => grid.y[jj * grid.nx + ii];
  return settle * ((at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b);
}

/**
 * How high the floor is at a point on the picture, in world units.
 *
 * The lie of the land, unless the point is on something raised above it: a
 * platform, a deck, a ladder or a bridge. Where they overlap the highest wins,
 * so a dais inside a terrace reads correctly and a ladder's top meets its deck.
 */
export function groundAt(m: MapDef, u: number, v: number): number {
  let y = landAt(m, u, v);
  if (m.hollow?.up) {
    const wall = wallPlan(m);
    const [x, z] = toWorld(m, u, v);
    if (wall && insideWall(wall, x, z)) y = m.hollow.up;
  }
  for (const p of m.platforms ?? []) {
    if (u >= p.u0 && u <= p.u1 && v >= p.v0 && v <= p.v1 && p.h > y) y = p.h;
  }
  for (const d of m.decks ?? []) {
    if (d.h > y && insideOutline(d.pts, u, v)) y = d.h;
  }
  if (m.spans?.length) {
    const [x, z] = toWorld(m, u, v);
    for (const s of m.spans) {
      const at = alongSpan(m, s, x, z);
      if (!at || at.off > s.w / 2) continue;
      const sy = spanHeight(s, at.t);
      if (sy > y) y = sy;
    }
  }
  return y;
}

/** The plan of the great wall a map stands inside (Plan 149): a rounded box about the part of the picture that is map. */
export interface WallPlan {
  ox: number;
  oz: number;
  a: number;
  b: number;
  n: number;
}

export function wallPlan(map: MapDef): WallPlan | null {
  const hollow = map.hollow;
  if (!hollow) return null;
  const [u0, v0, u1, v1] = map.edge ?? [0, 0, 1, 1];
  const [ox, oz] = hollow.at ? toWorld(map, hollow.at[0], hollow.at[1]) : toWorld(map, (u0 + u1) / 2, (v0 + v1) / 2);
  return { ox, oz, a: hollow.rx ?? ((u1 - u0) / 2) * map.w + 0.7, b: hollow.rz ?? ((v1 - v0) / 2) * map.h + 0.7, n: hollow.corners };
}

/** Is a world point inside the wall's plan? `grow` widens (or, negative, narrows) the plan first. */
export function insideWall(p: WallPlan, x: number, z: number, grow = 0): boolean {
  return Math.pow(Math.abs((x - p.ox) / (p.a + grow)), p.n) + Math.pow(Math.abs((z - p.oz) / (p.b + grow)), p.n) < 1;
}

/** Picture coords → world (x, z). The picture is centred on the origin; +z is down it. */
export function toWorld(m: MapDef, u: number, v: number): [number, number] {
  return [(u - 0.5) * m.w, (v - 0.5) * m.h];
}

/**
 * The centre of the cell under a point. The game lives on cells — a move is a
 * cell-to-cell decision and the walk is how the engine plays it.
 */
export function snapToCell(m: MapDef, p: THREE.Vector3): THREE.Vector3 {
  const ix = clamp(Math.floor(p.x + m.w / 2), 0, m.w - 1);
  const iz = clamp(Math.floor(p.z + m.h / 2), 0, m.h - 1);
  return new THREE.Vector3(ix + 0.5 - m.w / 2, 0, iz + 0.5 - m.h / 2);
}

/** Where cell *edges* fall relative to the origin, so grid lines land on them. */
export function gridOffset(m: MapDef): [number, number] {
  return [(m.w / 2) % 1, (m.h / 2) % 1];
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Make a traced map behave like a built one.
 *
 * A trace is a guess made by eye over a picture whose building was never
 * aligned to its own grid. In the built route the picture is only a
 * blueprint, so the geometry is free to be *right*: walls snap to cell edges
 * (nobody stands half inside one), a doorway narrower than a cell becomes
 * exactly one cell — five feet, a door — and a sconce hugs its wall. Diagonal
 * walls, props and pools are left as traced.
 */
export function normalizeMap(m: MapDef): MapDef {
  const ox = (m.w / 2) % 1;
  const oz = (m.h / 2) % 1;
  const snapX = (x: number) => Math.round(x - ox) + ox;
  const snapZ = (z: number) => Math.round(z - oz) + oz;
  const toUV = (x: number, z: number): [number, number] => [x / m.w + 0.5, z / m.h + 0.5];

  type W = { axis: "h" | "v" | "d"; line: number; lo: number; hi: number; raw: Seg };
  const ws: W[] = m.walls.map((seg) => {
    const [x0, z0] = toWorld(m, seg[0], seg[1]);
    const [x1, z1] = toWorld(m, seg[2], seg[3]);
    const axis: W["axis"] = Math.abs(z1 - z0) < 0.15 ? "h" : Math.abs(x1 - x0) < 0.15 ? "v" : "d";
    if (axis === "h") return { axis, line: snapZ((z0 + z1) / 2), lo: Math.min(x0, x1), hi: Math.max(x0, x1), raw: seg };
    if (axis === "v") return { axis, line: snapX((x0 + x1) / 2), lo: Math.min(z0, z1), hi: Math.max(z0, z1), raw: seg };
    return { axis, line: NaN, lo: 0, hi: 0, raw: seg };
  });

  // Doorways: on each line, a gap narrower than a cell but clearly meant as a
  // gap becomes one cell, centred where it was.
  const groups = new Map<string, W[]>();
  for (const w of ws) if (w.axis !== "d") groups.set(`${w.axis}:${w.line}`, [...(groups.get(`${w.axis}:${w.line}`) ?? []), w]);
  for (const g of groups.values()) {
    const sorted = [...g].sort((a, b) => a.lo - b.lo);
    for (let k = 1; k < sorted.length; k++) {
      const a = sorted[k - 1];
      const b = sorted[k];
      const gap = b.lo - a.hi;
      if (gap > 0.3 && gap < 1.0) {
        const c = (a.hi + b.lo) / 2;
        a.hi = c - 0.5;
        b.lo = c + 0.5;
      }
    }
  }
  // Ends onto cell edges; a wall that shrinks to nothing was inside a doorway.
  const walls: Seg[] = [];
  for (const w of ws) {
    if (w.axis === "d") {
      walls.push(w.raw);
      continue;
    }
    const snapEnd = w.axis === "h" ? snapX : snapZ;
    const lo = snapEnd(w.lo);
    const hi = snapEnd(w.hi);
    if (hi - lo < 0.25) continue;
    walls.push(w.axis === "h" ? [...toUV(lo, w.line), ...toUV(hi, w.line)] : [...toUV(w.line, lo), ...toUV(w.line, hi)]);
  }

  // Sconces hug the nearest wall, on the side they started.
  const segsW = walls.map((s) => {
    const [x0, z0] = toWorld(m, s[0], s[1]);
    const [x1, z1] = toWorld(m, s[2], s[3]);
    return { x0, z0, x1, z1 };
  });
  const torches = m.torches.map((t) => {
    const [u, v, shadow, kind, color] = t;
    if (kind === "post" || segsW.length === 0) return t;
    const [px, pz] = toWorld(m, u, v);
    let best = { d: Infinity, x: px, z: pz };
    for (const s of segsW) {
      const dx = s.x1 - s.x0;
      const dz = s.z1 - s.z0;
      const l2 = dx * dx + dz * dz || 1;
      const tt = clamp(((px - s.x0) * dx + (pz - s.z0) * dz) / l2, 0, 1);
      const qx = s.x0 + tt * dx;
      const qz = s.z0 + tt * dz;
      const d = Math.hypot(px - qx, pz - qz);
      if (d < best.d) {
        const nx = -dz / Math.sqrt(l2);
        const nz = dx / Math.sqrt(l2);
        const side = Math.sign((px - qx) * nx + (pz - qz) * nz) || 1;
        best = { d, x: qx + nx * side * 0.24, z: qz + nz * side * 0.24 };
      }
    }
    const [nu, nv] = toUV(best.x, best.z);
    return [nu, nv, shadow, kind, color] as MapDef["torches"][number];
  });

  return { ...m, walls, torches };
}
