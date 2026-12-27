import type { Bedrock, Canopy, Deck, Dress, Fence, Lamp, Limb, MapDef, Rise, Rock, Span, Track, Tree, Trunk } from "./maps";
import { DRESSES } from "./maps";

/**
 * Scene data that arrives with a battle map (Plan 149).
 *
 * The maps in this folder are files: someone traced them by hand. A map can
 * also carry its scene on its own row, as JSON, and the table sends it along
 * with the picture. The server checks it on the way in; this file reads it as
 * something that came over a wire anyway — every number is tested, every list
 * is capped — so a scene written by an older or newer server can leave a part
 * out but can never stop the table from drawing.
 */
const COLOUR = /^#[0-9a-fA-F]{6}$/;
const WEATHER = ["fireflies", "embers", "dust", "rain", "snow"] as const;

type Raw = Record<string, unknown>;

const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
const colour = (v: unknown): string | undefined => (typeof v === "string" && COLOUR.test(v) ? v : undefined);
const weather = (v: unknown): MapDef["weather"] => (WEATHER as readonly unknown[]).includes(v) ? (v as MapDef["weather"]) : undefined;

function uv(v: unknown): [number, number] | null {
  if (!Array.isArray(v) || v.length < 2) return null;
  const a = num(v[0], 0, 1);
  const b = num(v[1], 0, 1);
  return a === null || b === null ? null : [a, b];
}

function outline(v: unknown, least: number, most: number): [number, number][] | null {
  if (!Array.isArray(v)) return null;
  const pts = v.slice(0, most).map(uv).filter((p): p is [number, number] => p !== null);
  return pts.length >= least ? pts : null;
}

function list<T>(v: unknown, most: number, read: (item: Raw) => T | null): T[] {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  for (const item of v.slice(0, most)) {
    const got = isObj(item) ? read(item) : null;
    if (got !== null) out.push(got);
  }
  return out;
}

function view(v: unknown): { at: [number, number]; eye: [number, number, number] } | null {
  if (!isObj(v) || !Array.isArray(v.eye) || v.eye.length < 3) return null;
  const at = uv(v.at);
  const x = num(v.eye[0], -200, 200);
  const y = num(v.eye[1], 0.2, 200);
  const z = num(v.eye[2], -200, 200);
  return at && x !== null && y !== null && z !== null ? { at, eye: [x, y, z] } : null;
}

/** Read a plan of rock: rows of hex digits, all one length. Anything else is no plan. */
function bedrock(v: unknown): Bedrock | undefined {
  if (!isObj(v) || !Array.isArray(v.rows)) return undefined;
  const rows = v.rows.slice(0, 200);
  const cols = typeof rows[0] === "string" ? rows[0].length : 0;
  if (rows.length < 2 || cols < 2 || cols > 160) return undefined;
  const cells = new Float32Array(cols * rows.length);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (typeof row !== "string" || row.length !== cols) return undefined;
    for (let c = 0; c < cols; c++) {
      const digit = parseInt(row[c], 16);
      if (Number.isNaN(digit)) return undefined;
      cells[r * cols + c] = digit / 15;
    }
  }
  const h = num(v.h, 0.5, 12) ?? 3;
  const roof = num(v.roof, 1, 40);
  const out: Bedrock = { cols, rows: rows.length, cells, h };
  if (roof !== null) out.roof = Math.max(roof, h);
  const under = outline(v.under, 3, 64);
  if (under) out.under = under;
  return out;
}

/** The parts of a map definition a stored scene may set. */
export type ScenePatch = Partial<
  Pick<
    MapDef,
    | "light"
    | "sky"
    | "sun"
    | "fog"
    | "weather"
    | "eveningWeather"
    | "edge"
    | "groundTint"
    | "woods"
    | "surface"
    | "gridAt"
    | "decks"
    | "spans"
    | "limbs"
    | "trunks"
    | "rises"
    | "tracks"
    | "trees"
    | "rocks"
    | "fences"
    | "lamps"
    | "canopy"
    | "hollow"
    | "bedrock"
    | "look"
    | "eye"
    | "looks"
    | "arrive"
    | "landing"
  >
>;

/** Read a stored scene. Anything malformed is left out; nothing here throws. */
export function readScene(raw: unknown): ScenePatch | null {
  if (!isObj(raw)) return null;
  const out: ScenePatch = {};
  if (raw.light === "day" || raw.light === "torches") out.light = raw.light;
  out.sky = colour(raw.sky);
  out.sun = colour(raw.sun);
  out.groundTint = colour(raw.ground);
  const haze = num(raw.haze, 0, 0.2);
  if (haze !== null) out.fog = haze;
  out.weather = weather(raw.weather);
  out.eveningWeather = weather(raw.evening_weather);
  if (Array.isArray(raw.edge) && raw.edge.length >= 4) {
    const e = raw.edge.slice(0, 4).map((n) => num(n, 0, 1));
    if (e.every((n) => n !== null) && e[0]! < e[2]! && e[1]! < e[3]!) out.edge = e as [number, number, number, number];
  }
  if (raw.surface === "built" || raw.surface === "picture") out.surface = raw.surface;
  const cross = uv(raw.grid_at);
  if (cross) out.gridAt = cross;
  const woods = num(raw.woods, 0, 120);
  if (woods !== null) out.woods = Math.round(woods);

  out.decks = list<Deck>(raw.decks, 40, (d) => {
    const pts = outline(d.pts, 3, 64);
    const h = num(d.h, 0.01, 12);
    if (!pts || h === null) return null;
    const deck: Deck = { pts, h, posts: d.posts !== false };
    if (d.grown === true) deck.grown = true;
    const hang = num(d.hang, 0.01, 40);
    if (hang !== null && hang > h) deck.hang = hang;
    if ((DRESSES as readonly unknown[]).includes(d.dress)) deck.dress = d.dress as Dress;
    return deck;
  });
  out.spans = list<Span>(raw.spans, 40, (s) => {
    const pts = outline(s.pts, 2, 32);
    if (!pts || (s.kind !== "ladder" && s.kind !== "stairs" && s.kind !== "bridge")) return null;
    return { kind: s.kind, pts, w: num(s.w, 0.2, 6) ?? 1, h0: num(s.h0, 0, 12) ?? 0, h1: num(s.h1, 0, 12) ?? 0, arch: num(s.arch, 0, 6) ?? 0, cover: s.cover === true };
  });
  out.limbs = list<Limb>(raw.limbs, 80, (l) => {
    if (!Array.isArray(l.pts)) return null;
    const pts: [number, number, number][] = [];
    for (const p of l.pts.slice(0, 24)) {
      const at = uv(p);
      if (at) pts.push([at[0], at[1], (Array.isArray(p) ? num(p[2], -2, 40) : null) ?? 0]);
    }
    const r0 = num(l.r0, 0.03, 4);
    return pts.length >= 2 && r0 !== null ? { pts, r0, r1: num(l.r1, 0.02, 4) ?? r0 * 0.4 } : null;
  });
  out.trunks = list<Trunk>(raw.trunks, 8, (t) => {
    const at = uv([t.u, t.v]);
    const r = num(t.r, 0.2, 8);
    const h = num(t.h, 1, 40);
    if (!at || r === null || h === null) return null;
    const gap = num(t.gap_at, -360, 360);
    return {
      u: at[0],
      v: at[1],
      r,
      h,
      gapAt: gap === null ? undefined : (gap * Math.PI) / 180,
      gapWide: ((num(t.gap_wide, 10, 200) ?? 70) * Math.PI) / 180,
      gapHigh: num(t.gap_high, 0.5, 8) ?? 2,
      boughs: Math.round(num(t.boughs, 0, 16) ?? 7),
    };
  });
  out.rises = list<Rise>(raw.rises, 24, (r) => {
    const pts = outline(r.pts, 3, 64);
    const h = num(r.h, -4, 12);
    return pts && h !== null ? { pts, h, slope: num(r.slope, 0.2, 8) ?? 1.5 } : null;
  });
  out.tracks = list<Track>(raw.tracks, 6, (t) => {
    const pts = outline(t.pts, 2, 48);
    return pts ? { pts, w: num(t.w, 0.5, 8) ?? 2 } : null;
  });
  out.trees = list<Tree>(raw.trees, 80, (t) => {
    const at = uv([t.u, t.v]);
    return at ? { u: at[0], v: at[1], r: num(t.r, 0.12, 1.5) ?? 0.35, h: num(t.h, 4, 40) ?? 14 } : null;
  });
  out.rocks = list<Rock>(raw.rocks, 60, (r) => {
    const at = uv([r.u, r.v]);
    return at ? { u: at[0], v: at[1], r: num(r.r, 0.15, 5) ?? 0.5 } : null;
  });
  out.fences = list<Fence>(raw.fences, 12, (f) => {
    const pts = outline(f.pts, 2, 32);
    return pts ? { pts, h: num(f.h, 0.4, 2.5) ?? 0.9 } : null;
  });
  out.lamps = list<Lamp>(raw.lamps, 24, (l) => {
    const at = uv([l.u, l.v]);
    return at ? { u: at[0], v: at[1], y: num(l.y, 0, 30) ?? 1.6, colour: colour(l.colour), second: colour(l.second), scale: num(l.scale, 0.5, 4) ?? 1, hang: l.hang !== false, unlit: l.unlit === true, make: l.make === "silver" ? "silver" : undefined, marks: num(l.marks, 0, 2) ?? 0 } : null;
  });
  if (isObj(raw.canopy)) {
    const c = raw.canopy;
    const open: Canopy["open"] = [];
    if (Array.isArray(c.open)) {
      for (const o of c.open.slice(0, 12)) {
        const at = uv(o);
        const r = Array.isArray(o) ? num(o[2], 0.5, 40) : null;
        if (at && r !== null) open.push([at[0], at[1], r]);
      }
    }
    out.canopy = {
      h: num(c.h, 3, 40) ?? 9,
      cover: num(c.cover, 0, 1) ?? 0.55,
      open,
      strands: Math.round(num(c.strands, 0, 4000) ?? 0),
      strandLen: num(c.strand_len, 0.5, 20) ?? 4,
      curtain: num(c.curtain, 0, 1) ?? 0,
      shafts: Math.round(num(c.shafts, 0, 12) ?? 0),
      falling: Math.round(num(c.falling, 0, 400) ?? 0),
      leaf: colour(c.leaf),
    };
  }
  if (isObj(raw.hollow)) {
    const h = raw.hollow;
    const doors = list(h.doors, 12, (d) => {
      const at = uv([d.u, d.v]);
      return at ? { u: at[0], v: at[1], w: num(d.w, 0.6, 6) ?? 1.6, h: num(d.h, 1, 8) ?? 2.2 } : null;
    });
    out.hollow = {
      at: uv(h.at) ?? undefined,
      rx: num(h.rx, 2, 60) ?? undefined,
      rz: num(h.rz, 2, 60) ?? undefined,
      h: num(h.h, 1.5, 40) ?? 18,
      up: num(h.up, 0, 20) ?? 0,
      weave: num(h.weave, 0, 1) ?? 0,
      thick: num(h.thick, 0, 3) ?? 0,
      corners: num(h.corners, 2, 8) ?? 3.6,
      windows: Math.round(num(h.windows, 0, 24) ?? 0),
      doors,
      roof: h.roof === true,
      boards: h.boards === true,
      dress: (DRESSES as readonly unknown[]).includes(h.dress) ? (h.dress as Dress) : undefined,
    };
  }
  out.bedrock = bedrock(raw.bedrock);
  const home = view(raw.view);
  if (home) {
    out.look = home.at;
    out.eye = home.eye;
  }
  if (isObj(raw.views)) {
    const looks: NonNullable<MapDef["looks"]> = {};
    for (const [name, v] of Object.entries(raw.views).slice(0, 16)) {
      const got = view(v);
      if (got && /^[A-Za-z0-9_-]{1,24}$/.test(name)) looks[name] = got;
    }
    if (Object.keys(looks).length) out.looks = looks;
  }
  if (raw.arrive === true) out.arrive = true;
  out.landing = uv(raw.landing) ?? undefined;
  // Drop what was not set, so the map's own defaults stand.
  for (const k of Object.keys(out) as (keyof ScenePatch)[]) if (out[k] === undefined) delete out[k];
  return out;
}
