import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";

import type { MapDef, Track } from "../maps";
import { landAt, toWorld } from "../maps";
import { wallPlan, wallPoint } from "./geom";
import { noiseOver } from "./shader";

/**
 * The ground plan of a built outdoor scene (Plan 149): where the earth is bare
 * and where things grow, read from the map's own picture.
 *
 * The picture is the plan. Where it is open ground the earth is trodden; where
 * it is green, grass and bushes grow. Both the ground's shader and whatever is
 * planted on it read the same plan, so the grass stops where the earth starts.
 *
 * The mask's channels: red is how much bare earth, green is a slow
 * light-and-dark drift that breaks the tiling, blue is the shade under things
 * that stand over the ground, and alpha is how much of a road runs there.
 */
const MASK = 512;

export interface GroundPlan {
  mask: THREE.DataTexture;
  /** How bare the earth is at a picture point, 0 (growth) to 1 (trodden). Off the picture it is 0. */
  bare: (u: number, v: number) => number;
  /** How leafy the picture is at a point, 0 to 1: where bushes belong. Zero until the picture has been read. */
  leafy: (u: number, v: number) => number;
  /** How much of a road runs through a point, 0 to 1. */
  road: (u: number, v: number) => number;
}

/** Lay a road into a float field: full on its bed, a little less in its two wheel ruts, ragged at its edge. */
function layTrack(field: Float32Array, mw: number, mh: number, map: MapDef, t: Track): void {
  const pts = t.pts.map(([u, v]) => toWorld(map, u, v));
  const rough = noiseOver(31, map.w * 0.9, map.h * 0.9);
  const reach = t.w / 2 + 0.6;
  const x0 = Math.min(...pts.map((p) => p[0])) - reach;
  const x1 = Math.max(...pts.map((p) => p[0])) + reach;
  const z0 = Math.min(...pts.map((p) => p[1])) - reach;
  const z1 = Math.max(...pts.map((p) => p[1])) + reach;
  for (let y = Math.max(0, Math.floor((z0 / map.h + 0.5) * mh)); y <= Math.min(mh - 1, Math.ceil((z1 / map.h + 0.5) * mh)); y++) {
    for (let x = Math.max(0, Math.floor((x0 / map.w + 0.5) * mw)); x <= Math.min(mw - 1, Math.ceil((x1 / map.w + 0.5) * mw)); x++) {
      const wx = (x / mw - 0.5) * map.w;
      const wz = (y / mh - 0.5) * map.h;
      let d = Infinity;
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1];
        const dx = pts[i][0] - ax;
        const dz = pts[i][1] - az;
        const k = Math.min(1, Math.max(0, ((wx - ax) * dx + (wz - az) * dz) / (dx * dx + dz * dz || 1)));
        d = Math.min(d, Math.hypot(wx - (ax + dx * k), wz - (az + dz * k)));
      }
      const edge = t.w / 2 + (rough(wx * 0.9, wz * 0.9) - 0.5) * 0.7;
      const bed = Math.min(1, Math.max(0, (edge - d) / 0.4));
      const rut = Math.abs(d - t.w * 0.27) < 0.09 ? 0.62 : 1;
      const i = y * mw + x;
      field[i] = Math.max(field[i], bed * rut);
    }
  }
}

/** One blur pass over a float field, in place. */
function blur(field: Float32Array, w: number, h: number, r: number): void {
  const tmp = new Float32Array(field.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += field[y * w + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[y * w + x] = acc / (2 * r + 1);
        acc += field[y * w + Math.min(w - 1, x + r + 1)] - field[y * w + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        field[y * w + x] = acc / (2 * r + 1);
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
  }
}

/** Fill an outline into a float field (even-odd scanline). */
function fillOutline(field: Float32Array, w: number, h: number, pts: [number, number][], value: number): void {
  const ys = pts.map((p) => p[1] * h);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(h - 1, Math.ceil(Math.max(...ys)));
  for (let y = y0; y <= y1; y++) {
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = [pts[i][0] * w, pts[i][1] * h];
      const [bx, by] = [pts[j][0] * w, pts[j][1] * h];
      if (ay > y !== by > y) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.round(xs[k])); x <= Math.min(w - 1, Math.round(xs[k + 1])); x++) field[y * w + x] = value;
    }
  }
}

/**
 * Build the mask. `plan` is the picture's pixels at mask size, or null while
 * it loads (or if it cannot be read): then the earth is noise alone.
 */
function buildPlan(map: MapDef, plan: Uint8ClampedArray | null, mw: number, mh: number): GroundPlan {
  const earth = new Float32Array(mw * mh);
  const shade = new Float32Array(mw * mh);
  const leaf = new Float32Array(mw * mh);
  const road = new Float32Array(mw * mh);
  for (const t of map.tracks ?? []) layTrack(road, mw, mh, map, t);
  const [e0, f0, e1, f1] = map.edge ?? [0, 0, 1, 1];
  const over = (seed: number, f: number) => noiseOver(seed, (map.w / 2) * f, (map.h / 2) * f);
  const [n1, n2, n5, n6] = [over(1, 0.55), over(2, 1.7), over(5, 0.16), over(6, 0.5)];
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const u = x / mw;
      const v = y / mh;
      const wx = (u - 0.5) * map.w;
      const wz = (v - 0.5) * map.h;
      const patchy = n1(wx * 0.55, wz * 0.55) * 0.6 + n2(wx * 1.7, wz * 1.7) * 0.4;
      let open = 0.32;
      if (plan) {
        const o = (y * mw + x) * 4;
        const r = plan[o] / 255;
        const g = plan[o + 1] / 255;
        const b = plan[o + 2] / 255;
        // Leaf green reads as growth; pale or brown reads as open ground.
        const green = Math.min(1, Math.max(0, (g - Math.max(r, b * 1.25)) * 9));
        const lum = 0.3 * r + 0.6 * g + 0.1 * b;
        open = (1 - green) * Math.min(1, Math.max(0, (lum - 0.25) * 2.2));
        leaf[y * mw + x] = green * Math.min(1, Math.max(0, (0.78 - lum) * 3));
      }
      // Fade to grass at the edge of what is map: a scan's paper margin is not a clearing.
      const inset = Math.min(u - e0, e1 - u, v - f0, f1 - v);
      const inside = Math.min(1, Math.max(0, inset / 0.07));
      earth[y * mw + x] = open * (0.35 + 0.65 * patchy) * inside;
      // Nothing holds on a steep bank, and nothing grows in a road.
      if (map.rises?.length) {
        const steep = Math.hypot(landAt(map, u + 0.3 / map.w, v) - landAt(map, u - 0.3 / map.w, v), landAt(map, u, v + 0.3 / map.h) - landAt(map, u, v - 0.3 / map.h)) / 0.6;
        const scarp = Math.min(1, Math.max(0, (steep - 0.45) / 0.5));
        earth[y * mw + x] = Math.max(earth[y * mw + x], scarp * (0.55 + 0.45 * patchy));
        // A bank's bare face is drier and paler than the earth under the trees: halfway to the road's dust.
        road[y * mw + x] = Math.max(road[y * mw + x], scarp * 0.52);
      }
      earth[y * mw + x] = Math.max(earth[y * mw + x], road[y * mw + x]);
    }
  }
  // Under a raised floor nothing grows and little light falls.
  for (const d of map.decks ?? []) {
    fillOutline(earth, mw, mh, d.pts, 0.95);
    fillOutline(shade, mw, mh, d.pts, Math.min(1, 0.45 + d.h * 0.12));
  }
  if (map.light === "torches") {
    earth.fill(1);
    leaf.fill(0);
    shade.fill(0.6);
  }
  const wall = map.hollow?.boards ? wallPlan(map) : null;
  if (wall) {
    const ring: [number, number][] = [];
    for (let i = 0; i < 48; i++) {
      const [x, z] = wallPoint({ ...wall, a: wall.a + 0.8, b: wall.b + 0.8 }, (i / 48) * Math.PI * 2);
      ring.push([x / map.w + 0.5, z / map.h + 0.5]);
    }
    fillOutline(earth, mw, mh, ring, 1);
    fillOutline(shade, mw, mh, ring, 0.7);
  }
  for (const t of [...(map.trunks ?? []), ...(map.trees ?? [])]) {
    const n = 20;
    const ring: [number, number][] = [];
    const foot = Math.max(0.6, t.r * 1.5);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ring.push([t.u + (Math.sin(a) * foot) / map.w, t.v + (Math.cos(a) * foot) / map.h]);
    }
    fillOutline(earth, mw, mh, ring, 0.9);
    fillOutline(shade, mw, mh, ring, 0.55);
  }
  blur(earth, mw, mh, 3);
  blur(shade, mw, mh, 5);
  blur(leaf, mw, mh, 4);
  const data = new Uint8Array(mw * mh * 4);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const i = y * mw + x;
      // The texture's rows run bottom-up; the picture's run top-down.
      const o = ((mh - 1 - y) * mw + x) * 4;
      const wx = (x / mw - 0.5) * map.w;
      const wz = (y / mh - 0.5) * map.h;
      data[o] = Math.round(Math.min(1, earth[i]) * 255);
      data[o + 1] = Math.round((n5(wx * 0.16, wz * 0.16) * 0.65 + n6(wx * 0.5, wz * 0.5) * 0.35) * 255);
      data[o + 2] = Math.round(Math.min(1, shade[i]) * 255);
      data[o + 3] = Math.round(road[i] * 255);
    }
  }
  const tex = new THREE.DataTexture(data, mw, mh, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  const read = (field: Float32Array) => (u: number, v: number) => {
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    return field[Math.min(mh - 1, Math.floor(v * mh)) * mw + Math.min(mw - 1, Math.floor(u * mw))];
  };
  return { mask: tex, bare: read(earth), leafy: read(leaf), road: read(road) };
}

/** The picture's pixels at mask size. Rejects when the picture cannot be read (no CORS, no file). */
function readPlan(url: string, mw: number, mh: number): Promise<Uint8ClampedArray> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = mw;
        canvas.height = mh;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("no 2d context");
        ctx.drawImage(img, 0, 0, mw, mh);
        resolve(ctx.getImageData(0, 0, mw, mh).data);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };
    img.onerror = () => reject(new Error("the plan would not load"));
    img.src = url;
  });
}

// A plan is worked out once for a map and a picture. A scene that is still waiting on its files is
// rendered again each time one lands, and would otherwise work the same plan out every time.
const PLANS = new WeakMap<MapDef, { data: Uint8ClampedArray | null; plan: GroundPlan }[]>();

function planFor(map: MapDef, data: Uint8ClampedArray | null, mw: number, mh: number): GroundPlan {
  const made = PLANS.get(map) ?? [];
  const hit = made.find((m) => m.data === data);
  if (hit) return hit.plan;
  const plan = buildPlan(map, data, mw, mh);
  made.push({ data, plan });
  PLANS.set(map, made);
  return plan;
}

/** Read the map's picture into a ground plan. Until it loads, and if it cannot be read, the plan is noise alone. */
export function useGroundPlan(map: MapDef): GroundPlan {
  const mw = MASK;
  const mh = Math.max(64, Math.round((MASK * map.h) / map.w));
  const [plan, setPlan] = useState<{ url: string; data: Uint8ClampedArray } | null>(null);
  useEffect(() => {
    if (!map.url) return;
    let live = true;
    const url = map.url;
    readPlan(url, mw, mh)
      .then((data) => {
        if (live) setPlan({ url, data });
      })
      .catch(() => {
        /* the ground still works from noise alone */
      });
    return () => {
      live = false;
    };
  }, [map.url, mw, mh]);
  const built = useMemo(() => planFor(map, plan && plan.url === map.url ? plan.data : null, mw, mh), [map, plan, mw, mh]);
  useEffect(() => () => built.mask.dispose(), [built]);
  return built;
}
