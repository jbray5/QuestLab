import * as THREE from "three";

import type { Deck, MapDef, Span, WallPlan } from "../maps";
import { spanHeight, toWorld } from "../maps";
import { noise2 } from "./shader";

/**
 * Shapes the grove is built from (Plan 149): a tapered, knotted tube for
 * anything that grows, and an outline lifted into a slab for anything built.
 */

/** World position of a picture point, at a height. */
export function at(map: MapDef, u: number, v: number, y = 0): THREE.Vector3 {
  const [x, z] = toWorld(map, u, v);
  return new THREE.Vector3(x, y, z);
}

/**
 * A length of wood along a line of points: round, tapering from `r0` to `r1`,
 * a little knotted so it does not read as a pipe. `squash` flattens it (a
 * surface vein is wider than it is tall); `grain` is how many world units one
 * turn of the bark texture covers.
 */
export function limbGeometry(points: THREE.Vector3[], r0: number, r1: number, opts: { radial?: number; squash?: number; grain?: number; seed?: number; knots?: number; closed?: boolean } = {}): THREE.BufferGeometry {
  const radial = opts.radial ?? 10;
  const squash = opts.squash ?? 1;
  const grain = opts.grain ?? 1.6;
  const seed = opts.seed ?? 0;
  const knots = opts.knots ?? 0.14;
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const length = curve.getLength();
  const stations = Math.max(6, Math.min(96, Math.round(length * 3.5)));
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3();
  const lift = new THREE.Vector3();
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  for (let i = 0; i <= stations; i++) {
    const k = i / stations;
    curve.getPointAt(k, p);
    curve.getTangentAt(k, t);
    side.crossVectors(up, t);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    lift.crossVectors(t, side).normalize();
    // Taper, with the last tenth running to a point.
    const taper = r0 + (r1 - r0) * k;
    // A closed one is rounded shut at both ends, so neither shows as a cut tube.
    const shut = (u: number) => Math.sqrt(Math.max(0.0009, 1 - u * u));
    const tip = opts.closed ? (k < 0.05 ? shut(1 - k / 0.05) : k > 0.9 ? shut((k - 0.9) / 0.1) : 1) : k > 0.9 ? 1 - ((k - 0.9) / 0.1) * 0.7 : 1;
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const knot = 1 + knots * (noise2(k * length * 0.9 + seed, Math.cos(a) * 1.3 + Math.sin(a) * 0.7 + seed * 3, seed) - 0.5) * 2;
      const r = taper * tip * knot;
      const cx = Math.cos(a) * r;
      const cy = Math.sin(a) * r * squash;
      pos.push(p.x + side.x * cx + lift.x * cy, p.y + side.y * cx + lift.y * cy, p.z + side.z * cx + lift.z * cy);
      const nx = side.x * Math.cos(a) * squash + lift.x * Math.sin(a);
      const ny = side.y * Math.cos(a) * squash + lift.y * Math.sin(a);
      const nz = side.z * Math.cos(a) * squash + lift.z * Math.sin(a);
      const nl = Math.hypot(nx, ny, nz) || 1;
      nor.push(nx / nl, ny / nl, nz / nl);
      uv.push((j / radial) * Math.max(1, Math.round((Math.PI * 2 * taper) / grain)), (k * length) / grain);
    }
  }
  const ring = radial + 1;
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * ring + j;
      const b = a + ring;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** An outline on the picture as a flat shape in world x and z (shape y is −z, so a −90° turn about x lays it down). */
export function outlineShape(map: MapDef, pts: [number, number][]): THREE.Shape {
  const shape = new THREE.Shape();
  pts.forEach(([u, v], i) => {
    const [x, z] = toWorld(map, u, v);
    if (i === 0) shape.moveTo(x, -z);
    else shape.lineTo(x, -z);
  });
  shape.closePath();
  return shape;
}

/** The middle of an outline, in world x and z. */
export function outlineCentre(map: MapDef, pts: [number, number][]): [number, number] {
  let x = 0;
  let z = 0;
  for (const [u, v] of pts) {
    const [wx, wz] = toWorld(map, u, v);
    x += wx;
    z += wz;
  }
  return [x / pts.length, z / pts.length];
}

/** Merge geometries into one (positions, normals, uvs; indexed). Vertex colours come along when any part has them. */
export function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const tinted = parts.some((p) => p.attributes.color);
  let base = 0;
  for (const part of parts) {
    const g = part.index ? part : part.toNonIndexed();
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const t = g.attributes.uv as THREE.BufferAttribute | undefined;
    const c = g.attributes.color as THREE.BufferAttribute | undefined;
    for (let i = 0; i < p.count; i++) {
      if (tinted) col.push(c ? c.getX(i) : 1, c ? c.getY(i) : 1, c ? c.getZ(i) : 1);
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(t ? t.getX(i) : 0, t ? t.getY(i) : 0);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) idx.push(base + i);
    base += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  if (tinted) out.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  out.setIndex(idx);
  return out;
}

/** Which way the sun is, from the middle of the map: a raking light from the lower right of the picture, halfway up the sky. */
export function sunFrom(map: MapDef): THREE.Vector3 {
  return new THREE.Vector3(map.w * 0.5, map.w * 0.66, map.h * 0.34).normalize();
}

/** The point of the wall's plan at an angle round it. */
export function wallPoint(p: WallPlan, angle: number): [number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [p.ox + p.a * Math.sign(c) * Math.pow(Math.abs(c), 2 / p.n), p.oz + p.b * Math.sign(s) * Math.pow(Math.abs(s), 2 / p.n)];
}

/** Where the line from the middle through a point meets the wall. */
export function wallToward(p: WallPlan, x: number, z: number): [number, number] {
  const dx = x - p.ox;
  const dz = z - p.oz;
  const k = Math.pow(Math.pow(Math.abs(dx / p.a), p.n) + Math.pow(Math.abs(dz / p.b), p.n), -1 / p.n);
  return Number.isFinite(k) ? [p.ox + dx * k, p.oz + dz * k] : [p.ox + p.a, p.oz];
}

export type { WallPlan } from "../maps";
export { insideWall, wallPlan } from "../maps";

/** A point along a span, at its height. */
export function spanPoint(map: MapDef, s: Span, t: number): THREE.Vector3 {
  const pts = s.pts.map(([u, v]) => toWorld(map, u, v));
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let want = t * total;
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (want <= len || i === pts.length - 1) {
      const k = len > 1e-6 ? Math.min(1, want / len) : 0;
      return new THREE.Vector3(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, spanHeight(s, t), pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k);
    }
    want -= len;
  }
  return new THREE.Vector3(pts[0][0], s.h0, pts[0][1]);
}


/** The bridge that lands on a floor, if one does. */
function landsOn(map: MapDef, cx: number, cz: number, far: number): Span | null {
  let best: Span | null = null;
  let near = Infinity;
  for (const s of map.spans ?? []) {
    if (s.kind !== "bridge") continue;
    const [u, v] = s.pts[s.pts.length - 1];
    const [x, z] = toWorld(map, u, v);
    const d = Math.hypot(x - cx, z - cz);
    if (d < far + 0.9 && d < near) {
      best = s;
      near = d;
    }
  }
  return best;
}

/**
 * Which way the bough under a floor runs: from where its bridge lands (or,
 * with no bridge, from the wall) on through the floor's middle.
 */
export function boughHeading(map: MapDef, deck: Deck, wall: WallPlan, far: number): { span: Span | null; from: THREE.Vector3; ux: number; uz: number } {
  const [cx, cz] = outlineCentre(map, deck.pts);
  const span = landsOn(map, cx, cz, far);
  let from: THREE.Vector3;
  if (span) from = spanPoint(map, span, 1);
  else {
    const [wx, wz] = wallToward(wall, cx, cz);
    from = new THREE.Vector3(wx, deck.h, wz);
  }
  const l = Math.hypot(cx - from.x, cz - from.z) || 1;
  return { span, from, ux: (cx - from.x) / l, uz: (cz - from.z) / l };
}

/** How far a floor's furthest corner is from its middle. */
export function outlineRadius(map: MapDef, pts: [number, number][]): number {
  const [cx, cz] = outlineCentre(map, pts);
  return Math.max(...pts.map(([u, v]) => Math.hypot(toWorld(map, u, v)[0] - cx, toWorld(map, u, v)[1] - cz)));
}
