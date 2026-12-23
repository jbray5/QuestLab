import * as THREE from "three";

import type { MapDef } from "../maps";
import { toWorld } from "../maps";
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

/** Merge geometries that share the same attributes into one (positions, normals, uvs; indexed). */
export function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let base = 0;
  for (const part of parts) {
    const g = part.index ? part : part.toNonIndexed();
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const t = g.attributes.uv as THREE.BufferAttribute | undefined;
    for (let i = 0; i < p.count; i++) {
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
  out.setIndex(idx);
  return out;
}

/** Which way the sun is, from the middle of the map: a raking light from the lower right of the picture, halfway up the sky. */
export function sunFrom(map: MapDef): THREE.Vector3 {
  return new THREE.Vector3(map.w * 0.5, map.w * 0.66, map.h * 0.34).normalize();
}
