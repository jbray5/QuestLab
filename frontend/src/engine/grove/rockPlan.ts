import * as THREE from "three";

import type { Bedrock, MapDef } from "../maps";
import { noiseOver } from "./shader";

/**
 * The shapes of the rock a place is cut from (Plan 156).
 *
 * The scene carries a plan: how much rock is in each cell of a coarse grid laid
 * over the picture. Here the plan becomes a smooth field, and the line where
 * the field crosses a half is where the rock ends. From that line come three
 * surfaces that meet edge to edge:
 *
 * - the top of the rock, a little lumpy, rising as it goes deeper in;
 * - the wall, standing from the floor to the top along the line, with a foot
 *   that runs out onto the floor and a face that swells and steps;
 * - the roof, over the open ground, springing from the top of the wall and
 *   climbing with the distance from it, so a passage is low and a wide room
 *   is high.
 *
 * The roof faces down and is drawn one-sided: it is there from under it and
 * gone from over it. A fourth shape, the rock's plan laid flat on the floor,
 * is what shows where the rock has been cut away to see past it.
 */
/** Points of the working grid to the square. */
const PER = 3;
/** Rings of the wall, foot to top. */
const RINGS = 8;
/** World units one turn of the stone covers. */
export const TILE = 4.5;
/** How far from the rock the roof reaches its full height, in world units. */
const SPRING = 5;
const LEVEL = 0.5;
/** How far past the picture's edge the rock carries on, in world units, before it ends in a wall of its own. */
const BEYOND = 3;
/** How far over the floor the rock's flat plan lies. */
const CORE_AT = 0.07;

export interface RockShapes {
  rock: THREE.BufferGeometry;
  /** The rock's plan laid flat on the floor: what shows where the rock is cut away. */
  core: THREE.BufferGeometry;
  roof: THREE.BufferGeometry | null;
}

/** A surface being put together: positions, texture coordinates, a shade for each point, and its triangles. */
class Surface {
  pos: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  point(x: number, y: number, z: number, u: number, v: number, shade: number): number {
    this.pos.push(x, y, z);
    this.uv.push(u, v);
    this.col.push(shade, shade, shade);
    return this.pos.length / 3 - 1;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

/** Distance from every grid point to the nearest point where `from` holds, in world units (two chamfer passes). */
function spread(from: (i: number) => boolean, nx: number, nz: number, step: number): Float32Array {
  const d = new Float32Array(nx * nz);
  const far = 1e6;
  const diag = step * Math.SQRT2;
  for (let i = 0; i < d.length; i++) d[i] = from(i) ? 0 : far;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const at = j * nx + i;
      let best = d[at];
      if (i > 0) best = Math.min(best, d[at - 1] + step);
      if (j > 0) {
        best = Math.min(best, d[at - nx] + step);
        if (i > 0) best = Math.min(best, d[at - nx - 1] + diag);
        if (i < nx - 1) best = Math.min(best, d[at - nx + 1] + diag);
      }
      d[at] = best;
    }
  }
  for (let j = nz - 1; j >= 0; j--) {
    for (let i = nx - 1; i >= 0; i--) {
      const at = j * nx + i;
      let best = d[at];
      if (i < nx - 1) best = Math.min(best, d[at + 1] + step);
      if (j < nz - 1) {
        best = Math.min(best, d[at + nx] + step);
        if (i < nx - 1) best = Math.min(best, d[at + nx + 1] + diag);
        if (i > 0) best = Math.min(best, d[at + nx - 1] + diag);
      }
      d[at] = best;
    }
  }
  return d;
}

/** Whether a picture point lies inside an outline (even-odd). */
function inside(pts: [number, number][], u: number, v: number): boolean {
  let within = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [au, av] = pts[i];
    const [bu, bv] = pts[j];
    if (av > v !== bv > v && u < au + ((v - av) / (bv - av)) * (bu - au)) within = !within;
  }
  return within;
}

/** How much rock the plan has at a picture point, 0 to 1. A half is where the rock ends, give or take the softening its built shape adds. */
export function rockAt(plan: Bedrock, u: number, v: number): number {
  const x = Math.min(plan.cols - 1, Math.max(0, u * plan.cols - 0.5));
  const y = Math.min(plan.rows - 1, Math.max(0, v * plan.rows - 0.5));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(plan.cols - 1, x0 + 1);
  const y1 = Math.min(plan.rows - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const top = plan.cells[y0 * plan.cols + x0] * (1 - fx) + plan.cells[y0 * plan.cols + x1] * fx;
  const bot = plan.cells[y1 * plan.cols + x0] * (1 - fx) + plan.cells[y1 * plan.cols + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

/**
 * The plan as a smooth field on the working grid: above a half is rock. The grid reaches past the
 * picture, and out there the plan carries on as it was at the edge: rock that runs off the picture
 * is thick enough to be a wall, and a passage that runs off it goes on into the dark. The grid's
 * own rim is always open, so the rock ends there.
 */
function fieldOf(plan: Bedrock, nx: number, nz: number, uOf: (i: number) => number, vOf: (j: number) => number): Float32Array {
  const raw = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) raw[j * nx + i] = rockAt(plan, uOf(i), vOf(j));
  }
  // One soft pass, so a plan drawn in cells does not come out in steps.
  const field = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (i === 0 || j === 0 || i === nx - 1 || j === nz - 1) continue;
      const at = j * nx + i;
      field[at] = (raw[at] * 4 + (raw[at - 1] + raw[at + 1] + raw[at - nx] + raw[at + nx]) * 2 + raw[at - nx - 1] + raw[at - nx + 1] + raw[at + nx - 1] + raw[at + nx + 1]) / 16;
    }
  }
  return field;
}

/** Build the rock (its top and its walls, as one surface) and, when the plan has one, the roof. */
export function rockShapes(map: MapDef, plan: Bedrock): RockShapes {
  const wide = map.w + BEYOND * 2;
  const long = map.h + BEYOND * 2;
  const nx = Math.max(3, Math.round(wide * PER) + 1);
  const nz = Math.max(3, Math.round(long * PER) + 1);
  const dx = wide / (nx - 1);
  const dz = long / (nz - 1);
  const step = (dx + dz) / 2;
  const X = (i: number) => -wide / 2 + i * dx;
  const Z = (j: number) => -long / 2 + j * dz;
  // Where a grid point is on the picture, held to its edge beyond it.
  const uOf = (i: number) => Math.min(1, Math.max(0, X(i) / map.w + 0.5));
  const vOf = (j: number) => Math.min(1, Math.max(0, Z(j) / map.h + 0.5));
  const field = fieldOf(plan, nx, nz, uOf, vOf);
  const isRock = (i: number) => field[i] >= LEVEL;
  // How deep into the rock, and how far out over open ground, each grid point is. A point beside
  // the line is nearer to it than a whole step: the field says how much nearer.
  const nearLine = (at: number) => Math.min(1, Math.abs(field[at] - LEVEL) * 2) * step;
  const depthRaw = spread((i) => !isRock(i), nx, nz, step);
  const reachRaw = spread(isRock, nx, nz, step);
  const depth = (at: number) => Math.max(0, depthRaw[at] - step) + nearLine(at);
  const reach = (at: number) => Math.max(0, reachRaw[at] - step) + nearLine(at);

  const over = (seed: number, f: number) => {
    const n = noiseOver(seed, (wide / 2 + 1) * f, (long / 2 + 1) * f);
    return (x: number, z: number) => n(x * f, z * f);
  };
  const lump = over(41, 0.45);
  const knob = over(42, 1.3);
  const swell = over(43, 0.55);
  const toe = over(44, 0.4);
  const drip = over(45, 0.85);

  /** The top of the rock at its edge, and deeper in. */
  const edgeTop = (x: number, z: number) => plan.h + 0.5 * (lump(x, z) - 0.5) + 0.16 * (knob(x, z) - 0.5);
  const top = (x: number, z: number, deep: number) => edgeTop(x, z) + 0.32 * Math.min(deep, 3);
  const rise = (plan.roof ?? plan.h) - plan.h;
  const roofAt = (x: number, z: number, out: number) => {
    const k = Math.min(1, out / SPRING);
    const hang = Math.min(1, out / 1.2);
    return edgeTop(x, z) + rise * (1 - (1 - k) * (1 - k)) - hang * (0.55 * Math.pow(drip(x, z), 2.2) + 0.3 * (knob(x, z) - 0.5));
  };

  // Where the line crosses each edge of the grid it crosses. An edge is known by a number:
  // the one running across from a point, or the one running down from it.
  const across = (i: number, j: number) => j * nx + i;
  const down = (i: number, j: number) => nx * nz + j * nx + i;
  const crossing = new Map<number, [number, number]>();
  const crossAt = (key: number): [number, number] => {
    let p = crossing.get(key);
    if (p) return p;
    const runsDown = key >= nx * nz;
    const at = runsDown ? key - nx * nz : key;
    const i = at % nx;
    const j = Math.floor(at / nx);
    const a = field[at];
    const b = field[runsDown ? at + nx : at + 1];
    const t = Math.min(0.999, Math.max(0.001, (LEVEL - a) / (b - a || 1)));
    p = runsDown ? [X(i), Z(j) + t * dz] : [X(i) + t * dx, Z(j)];
    crossing.set(key, p);
    return p;
  };

  const rock = new Surface();
  const roof = new Surface();
  const rockPoint = new Map<number, number>();
  const roofPoint = new Map<number, number>();
  // Grid points are keyed below zero, crossings at or above it, so one map serves both.
  const onRock = (key: number, isCross: boolean): number => {
    const k = isCross ? key : -1 - key;
    let n = rockPoint.get(k);
    if (n !== undefined) return n;
    const [x, z] = isCross ? crossAt(key) : [X(key % nx), Z(Math.floor(key / nx))];
    const deep = isCross ? 0 : depth(key);
    n = rock.point(x, top(x, z, deep), z, x / TILE, z / TILE, 0.34 + 0.12 * Math.min(1, deep / 2));
    rockPoint.set(k, n);
    return n;
  };
  const onRoof = (key: number, isCross: boolean): number => {
    const k = isCross ? key : -1 - key;
    let n = roofPoint.get(k);
    if (n !== undefined) return n;
    const [x, z] = isCross ? crossAt(key) : [X(key % nx), Z(Math.floor(key / nx))];
    const out = isCross ? 0 : reach(key);
    n = roof.point(x, roofAt(x, z, out), z, x / TILE, z / TILE, 0.82 - 0.3 * Math.min(1, out / SPRING));
    roofPoint.set(k, n);
    return n;
  };

  const roofed = plan.roof !== undefined;
  const under = plan.under && plan.under.length >= 3 ? plan.under : null;
  /** The line itself: from each crossing, the next one along with the rock on the right hand. */
  const next = new Map<number, number>();
  type Stop = { key: number; cross: boolean; rock: boolean };
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      // The cell's corners in order round it, and the edge that leaves each.
      const corners = [j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i];
      const edges = [across(i, j), down(i + 1, j), across(i, j + 1), down(i, j)];
      const solid = corners.map(isRock);
      const count = solid.filter(Boolean).length;
      const covered = roofed && (!under || inside(under, (uOf(i) + uOf(i + 1)) / 2, (vOf(j) + vOf(j + 1)) / 2));
      if (count === 4) {
        const [a, b, c, d] = corners.map((k) => onRock(k, false));
        rock.idx.push(a, d, c, a, c, b);
        continue;
      }
      if (count === 0) {
        if (covered) {
          const [a, b, c, d] = corners.map((k) => onRoof(k, false));
          roof.idx.push(a, b, c, a, c, d);
        }
        continue;
      }
      const ring: Stop[] = [];
      for (let k = 0; k < 4; k++) {
        ring.push({ key: corners[k], cross: false, rock: solid[k] });
        if (solid[k] !== solid[(k + 1) % 4]) ring.push({ key: edges[k], cross: true, rock: true });
      }
      // The rock's share of the cell: one piece, fanned from its first point, facing up.
      const mine = ring.filter((s) => s.rock);
      const p = mine.map((s) => onRock(s.key, s.cross));
      for (let k = 1; k + 1 < p.length; k++) rock.idx.push(p[0], p[k + 1], p[k]);
      for (let k = 0; k < mine.length; k++) {
        const to = mine[(k + 1) % mine.length];
        if (mine[k].cross && to.cross) next.set(mine[k].key, to.key);
      }
      if (!covered) continue;
      // The open share, facing down. Two opposite open corners are two pieces, not one.
      const open = ring.filter((s) => s.cross || !s.rock);
      const split = count === 2 && solid[0] === solid[2];
      if (split) {
        for (let k = 0; k < open.length; k++) {
          if (open[k].cross) continue;
          const before = open[(k + open.length - 1) % open.length];
          const after = open[(k + 1) % open.length];
          roof.idx.push(onRoof(before.key, true), onRoof(open[k].key, false), onRoof(after.key, true));
        }
      } else {
        const q = open.map((s) => onRoof(s.key, s.cross));
        for (let k = 1; k + 1 < q.length; k++) roof.idx.push(q[0], q[k], q[k + 1]);
      }
    }
  }

  // The plan on the floor: the top's own points and triangles, laid flat just over the grid lines.
  const core = new THREE.BufferGeometry();
  const flat = rock.pos.slice();
  for (let i = 1; i < flat.length; i += 3) flat[i] = CORE_AT;
  core.setAttribute("position", new THREE.Float32BufferAttribute(flat, 3));
  core.setIndex(rock.idx.slice());

  // The walls: walk each closed run of the line, and stand a ribbon on it.
  const fieldAt = (x: number, z: number): number => {
    const gx = Math.min(nx - 1.001, Math.max(0, (x + wide / 2) / dx));
    const gz = Math.min(nz - 1.001, Math.max(0, (z + long / 2) / dz));
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const at = j * nx + i;
    return (field[at] * (1 - fx) + field[at + 1] * fx) * (1 - fz) + (field[at + nx] * (1 - fx) + field[at + nx + 1] * fx) * fz;
  };
  const walked = new Set<number>();
  for (const start of next.keys()) {
    if (walked.has(start)) continue;
    const run: number[] = [];
    let at: number | undefined = start;
    while (at !== undefined && !walked.has(at)) {
      walked.add(at);
      run.push(at);
      at = next.get(at);
    }
    // A run that does not come back to where it began is a flaw in the plan: leave it unwalled.
    if (at !== start || run.length < 3) continue;
    let along = 0;
    const first = rock.pos.length / 3;
    for (let m = 0; m <= run.length; m++) {
      const [x, z] = crossAt(run[m % run.length]);
      if (m > 0) {
        const [px, pz] = crossAt(run[m - 1]);
        along += Math.hypot(x - px, z - pz);
      }
      // Which way is out of the rock: down the field's slope.
      const e = step * 0.75;
      let ox = fieldAt(x - e, z) - fieldAt(x + e, z);
      let oz = fieldAt(x, z - e) - fieldAt(x, z + e);
      const len = Math.hypot(ox, oz) || 1;
      ox /= len;
      oz /= len;
      const crest = edgeTop(x, z);
      for (let k = 0; k <= RINGS; k++) {
        const t = k / RINGS;
        const y = -0.3 + (crest + 0.3) * t;
        const up = Math.max(0, y);
        // The foot runs out onto the floor; the face swells and steps; at the top it is back on the line.
        const body = Math.sin(Math.PI * Math.min(1, up / crest));
        const foot = 0.55 * Math.exp(-up / 0.5) * (0.3 + 0.9 * toe(x, z)) * (1 - t);
        const face = body * (0.6 * (swell(x + y * 0.21, z - y * 0.17) - 0.5) + 0.3 * (knob(x + y * 0.4, z + y * 0.3) - 0.5) + 0.07 * Math.sin(y * 4.6 + lump(x, z) * 9));
        const push = foot + face;
        rock.point(x + ox * push, y, z + oz * push, along / TILE, y / TILE, 0.66 + 0.34 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.8)));
      }
    }
    const row = RINGS + 1;
    for (let m = 0; m < run.length; m++) {
      for (let k = 0; k < RINGS; k++) {
        const a = first + m * row + k;
        const b = a + row;
        rock.idx.push(a, b + 1, b, a, a + 1, b + 1);
      }
    }
  }

  return { rock: rock.geometry(), core, roof: roofed && roof.idx.length ? roof.geometry() : null };
}
