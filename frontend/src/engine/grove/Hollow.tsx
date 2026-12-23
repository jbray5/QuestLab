import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { Hollow, MapDef } from "../maps";
import { toWorld } from "../maps";
import { usePbr } from "../materials";
import type { WallPlan } from "./geom";
import { limbGeometry, mergeGeometries, wallPlan, wallPoint } from "./geom";
import { grove, moss, noise2, rnd, seeThrough, shade } from "./shader";

/**
 * The inside of one great tree (Plan 149).
 *
 * A map with a `hollow` is not a place with a tree on it: it is a tree. This
 * is its wall of living wood — flaring onto the floor in buttresses, furrowed,
 * mossed where it faces up — and the room the wall holds: a floor of boards,
 * doorways out to whatever the tree carries, and a roof nobody sees that
 * keeps the sun out, so the room is lit by its lamps.
 *
 * The wall is cut, the way a model of a house is: a thick one shows the pale
 * wood of its heart along the top, and the side between the camera and the
 * table drops to a low rim.
 */
const AROUND = 240;
const RINGS = 22;
const TURNS = 18; // times the bark wraps the wall
const TILE = 4.2; // world units of height one turn of the bark covers
const PLANK = 2.4;

/** How far the wall's inner face stands in from its plan, at an angle and a height. */
function inset(angle: number, y: number): number {
  // Buttresses: the foot runs out onto the floor in great toes.
  const toe = Math.pow(Math.max(0, 0.5 + 0.5 * Math.sin(angle * 13 + 1.7 * Math.sin(angle * 5 + 0.4))), 2.4);
  const flare = (0.85 * Math.exp(-y / 0.6) + 0.4 * Math.exp(-y / 3.2)) * (0.25 + 0.95 * toe);
  // Furrows that run up it, and the slow swell of old wood.
  const furrow = 0.16 * Math.sin(angle * 61 + 1.4 * Math.sin(y * 0.35 + angle * 3)) + 0.3 * (noise2(angle * 6.5, y * 0.22, 3) - 0.5) + 0.12 * (noise2(angle * 21, y * 0.7, 4) - 0.5);
  // It leans in as it climbs: the room narrows overhead.
  return flare + furrow + 0.055 * y;
}

/**
 * How far the outer face stands out, for a wall with thickness. `y` is the
 * height above the ground, and `up` how high the room's floor stands: a trunk
 * that carries its room aloft spreads further at the foot.
 */
function outset(angle: number, y: number, thick: number, up: number): number {
  const toe = Math.pow(Math.max(0, 0.5 + 0.5 * Math.sin(angle * 11 + 2.1)), 2);
  return thick + (0.9 + 0.6 * up) * Math.exp(-y / (0.7 + 0.4 * up)) * (0.2 + toe) + 0.14 * Math.sin(angle * 53 + y * 0.4) + 0.24 * (noise2(angle * 7, y * 0.25, 6) - 0.5);
}

interface Column {
  angle: number;
  x: number;
  z: number;
  /** Unit vector from the middle out through this column. */
  ox: number;
  oz: number;
  top: number;
  /** How much of the wall's swell a room this size can carry: a small room keeps a plainer wall. */
  fit: number;
}

function columns(plan: WallPlan, hollow: Hollow): Column[] {
  const fit = Math.min(1, Math.max(0.2, Math.pow(Math.min(plan.a, plan.b) / 4.3, 2)));
  return Array.from({ length: AROUND + 1 }, (_, i) => {
    const angle = ((i % AROUND) / AROUND) * Math.PI * 2;
    const [x, z] = wallPoint(plan, angle);
    const d = Math.hypot(x - plan.ox, z - plan.oz) || 1;
    // A cut wall is not cut level.
    const top = hollow.h + (hollow.thick > 0 ? 0.4 * (noise2(angle * 5, 1.3, 5) - 0.5) : 0);
    return { angle, x, z, ox: (x - plan.ox) / d, oz: (z - plan.oz) / d, top, fit };
  });
}

// Heights are above the room's floor: the inner face starts just under it, the outer runs down to the ground.
const heightAt = (c: Column, j: number) => -0.3 + (c.top + 0.3) * Math.pow(j / RINGS, 1.5);
const heightOut = (up: number) => (c: Column, j: number) => -up - 0.3 + (c.top + up + 0.3) * Math.pow(j / RINGS, 1.25);
const inner = (c: Column, y: number) => {
  const k = inset(c.angle, Math.max(0, y)) * c.fit;
  return new THREE.Vector3(c.x - c.ox * k, y, c.z - c.oz * k);
};
const outer = (c: Column, y: number, thick: number, up: number) => {
  const k = outset(c.angle, Math.max(0, y + up), thick, up);
  return new THREE.Vector3(c.x + c.ox * k, y, c.z + c.oz * k);
};

interface Doorway {
  /** The column it is centred on, and its half-width in columns. */
  at: number;
  half: number;
  h: number;
}

function doorways(map: MapDef, hollow: Hollow, cols: Column[]): Doorway[] {
  let round = 0;
  for (let i = 0; i < AROUND; i++) round += Math.hypot(cols[i + 1].x - cols[i].x, cols[i + 1].z - cols[i].z);
  const step = round / AROUND;
  return hollow.doors.map((d) => {
    const [x, z] = toWorld(map, d.u, d.v);
    let at = 0;
    let best = Infinity;
    for (let i = 0; i < AROUND; i++) {
      const far = Math.hypot(cols[i].x - x, cols[i].z - z);
      if (far < best) {
        best = far;
        at = i;
      }
    }
    return { at, half: Math.max(1.5, d.w / 2 / step), h: d.h };
  });
}

/** How high the doorway over a column stands open (0 where there is none). */
function openOver(doors: Doorway[], i: number): number {
  let open = 0;
  for (const d of doors) {
    const off = Math.abs(((i - d.at + AROUND * 1.5) % AROUND) - AROUND / 2) / d.half;
    if (off < 1) open = Math.max(open, d.h * Math.sqrt(1 - off * off));
  }
  return open;
}

function faceGeometry(cols: Column[], doors: Doorway[], point: (c: Column, y: number) => THREE.Vector3, level: (c: Column, j: number) => number, flip: boolean): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= RINGS; j++) {
    for (let i = 0; i <= AROUND; i++) {
      const y = level(cols[i], j);
      const p = point(cols[i], y);
      pos.push(p.x, p.y, p.z);
      uv.push((i / AROUND) * TURNS, y / TILE);
    }
  }
  const row = AROUND + 1;
  for (let j = 0; j < RINGS; j++) {
    for (let i = 0; i < AROUND; i++) {
      const mid = (level(cols[i], j) + level(cols[i], j + 1)) / 2;
      // A doorway opens from the floor up; under the floor the wall is whole.
      if (mid > -0.12 && mid < openOver(doors, i + 0.5)) continue;
      const a = j * row + i;
      const b = a + row;
      if (flip) idx.push(a, a + 1, b, a + 1, b + 1, b);
      else idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // The seam column shares its place with column 0: give both the same normal.
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let j = 0; j <= RINGS; j++) {
    const a = j * row;
    const b = a + AROUND;
    const x = n.getX(a) + n.getX(b);
    const y = n.getY(a) + n.getY(b);
    const z = n.getZ(a) + n.getZ(b);
    const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l);
    n.setXYZ(b, x / l, y / l, z / l);
  }
  return g;
}

/** The cut along the top of a thick wall: the pale wood of its heart. */
function cutGeometry(cols: Column[], thick: number, up: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  cols.forEach((c, i) => {
    const a = inner(c, c.top);
    const b = outer(c, c.top, thick, up);
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    uv.push(i * 0.35, 0, i * 0.35, 1);
  });
  for (let i = 0; i < AROUND; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A wall woven of great stems: two families that lean opposite ways and cross,
 * one passing outside the other, with the day showing between them. Nothing
 * stands in a doorway, and a stem that would lean across one goes straight up.
 */
function stemsGeometry(cols: Column[], doors: Doorway[], hollow: Hollow): THREE.BufferGeometry | null {
  let round = 0;
  for (let i = 0; i < AROUND; i++) round += Math.hypot(cols[i + 1].x - cols[i].x, cols[i + 1].z - cols[i].z);
  const count = Math.max(8, Math.round(round / (0.5 + 0.8 * hollow.weave)));
  const parts: THREE.BufferGeometry[] = [];
  const N = 10;
  for (let s = 0; s < count; s++) {
    const base = ((s + 0.6 * rnd(s, 201)) / count) * AROUND;
    if (openOver(doors, base) > 0) continue;
    const dir = (s >> 1) % 2 ? 1 : -1;
    const path = (lean: number): THREE.Vector3[] | null => {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= N; k++) {
        const t = k / N;
        const y = -hollow.up - 0.35 + (hollow.h + hollow.up + 0.7) * t;
        const ci = base + lean * t * t * (3 - 2 * t);
        const open = openOver(doors, ci);
        if (open > 0 && y > -0.1 && y < open + 0.25) return null;
        const c = cols[((Math.round(ci) % AROUND) + AROUND) % AROUND];
        // Spread at the foot, through the wall's thickness one side or the other, and in over the room as it climbs.
        const foot = (0.5 + 0.7 * rnd(s, 204)) * Math.exp(-(y + hollow.up + 0.35) / 0.9);
        const k2 = hollow.thick * (0.5 + dir * 0.36 * Math.sin(t * Math.PI)) + foot - 1.1 * Math.pow(t, 3) + 0.25 * (noise2(s * 3.1, t * 2.2, 14) - 0.5);
        pts.push(new THREE.Vector3(c.x + c.ox * k2, y, c.z + c.oz * k2));
      }
      return pts;
    };
    // One in four is a great stem; the rest are the lesser ones that cross between them.
    const great = s % 4 === 0;
    const reach = (AROUND / count) * (great ? 0.5 + 0.6 * rnd(s, 202) : 1.0 + 1.3 * rnd(s, 202));
    const pts = path(dir * reach) ?? path(dir * reach * 0.4) ?? path(0);
    if (!pts) continue;
    const r = great ? 0.36 + 0.2 * rnd(s, 203) : 0.12 + 0.13 * rnd(s, 203);
    parts.push(limbGeometry(pts, r, r * 0.4, { radial: 9, grain: 1.6, seed: 300 + s, knots: 0.12, closed: true }));
  }
  return parts.length ? mergeGeometries(parts) : null;
}

/** The lip of each doorway: one thick arch of living wood through the wall's thickness. */
function lipGeometry(cols: Column[], doors: Doorway[], thick: number, up: number): THREE.BufferGeometry | null {
  const parts = doors.map((d, index) => {
    const n = 14;
    const pts: THREE.Vector3[] = [];
    let wide = 0.3;
    for (let k = 0; k <= n; k++) {
      const t = (k / n) * 2 - 1;
      const c = cols[(Math.round(d.at + t * d.half * 1.08) + AROUND) % AROUND];
      const y = k === 0 || k === n ? -0.15 : d.h * Math.sqrt(Math.max(0, 1 - t * t));
      const a = inner(c, Math.max(y, 1));
      const b = outer(c, Math.max(y, 1), thick, up);
      if (y > 1) wide = Math.max(wide, a.distanceTo(b) * 0.5);
      pts.push(a.lerp(b, 0.5).setY(y));
    }
    const r = Math.min(0.4, wide);
    return limbGeometry(pts, r, r, { radial: 10, grain: 1.4, seed: 120 + index, knots: 0.22, closed: true });
  });
  return parts.length ? mergeGeometries(parts) : null;
}

/** A flat fan over the room at a height, a little inside or outside the wall's plan. */
function fan(plan: WallPlan, cols: Column[], y: number, grow: number): THREE.BufferGeometry {
  const pos: number[] = [plan.ox, y, plan.oz];
  const uv: number[] = [plan.ox / PLANK, plan.oz / PLANK];
  const idx: number[] = [];
  cols.forEach((c) => {
    pos.push(c.x + c.ox * grow, y, c.z + c.oz * grow);
    uv.push((c.x + c.ox * grow) / PLANK, (c.z + c.oz * grow) / PLANK);
  });
  for (let i = 1; i <= AROUND; i++) idx.push(0, i + 1, i);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const DAY = new THREE.Color("#cfdfa6");
const NIGHT = new THREE.Color("#2b3a5c");

/** The openings: each a patch of the sky outside, bright by day and blue by night, in a dark lip of wood. */
function windows(cols: Column[], plan: WallPlan, hollow: Hollow): { glass: THREE.BufferGeometry | null; lip: THREE.BufferGeometry | null } {
  const glass: number[] = [];
  const lip: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const push = (into: number[], centre: THREE.Vector3, side: THREE.Vector3, inward: THREE.Vector3, w: number, h: number, off: number) => {
    const c = centre.clone().addScaledVector(inward, off);
    const seg = 14;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      for (const p of [null, a0, a1]) {
        const q = p === null ? c : c.clone().addScaledVector(side, Math.cos(p) * w).addScaledVector(up, Math.sin(p) * h * (1 + 0.25 * Math.sin(p)));
        into.push(q.x, q.y, q.z);
      }
    }
  };
  for (let i = 0; i < hollow.windows; i++) {
    const c = cols[Math.floor(((i + 0.2 + 0.6 * rnd(i, 111)) / hollow.windows) * AROUND) % AROUND];
    const y = Math.min(hollow.h - 1.4, 3.4 + rnd(i, 112) * Math.min(6, hollow.h * 0.35));
    if (y < 1.6) continue;
    const centre = inner(c, y);
    const inward = new THREE.Vector3(plan.ox - centre.x, 0, plan.oz - centre.z).normalize();
    const side = new THREE.Vector3(-inward.z, 0, inward.x);
    const w = 0.42 + rnd(i, 113) * 0.38;
    const tall = w * (1.3 + rnd(i, 114) * 0.7);
    push(lip, centre, side, inward, w * 1.45, tall * 1.3, 0.1);
    push(glass, centre, side, inward, w, tall, 0.16);
  }
  const make = (arr: number[]) => {
    if (!arr.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    return g;
  };
  return { glass: make(glass), lip: make(lip) };
}

export function GreatWall({ map, hollow, onClick }: { map: MapDef; hollow: Hollow; onClick: (p: THREE.Vector3) => void }) {
  const bark = usePbr("bark", [1, 1]);
  const wood = usePbr("deck", [1, 1]);
  const built = useMemo(() => {
    const plan = wallPlan(map);
    if (!plan) return null;
    const cols = columns(plan, hollow);
    const doors = doorways(map, hollow, cols);
    const thick = hollow.thick;
    const up = hollow.up;
    const woven = hollow.weave > 0;
    const wall = woven ? null : faceGeometry(cols, doors, inner, heightAt, false);
    const outside: THREE.BufferGeometry[] = [];
    if (woven) {
      const stems = stemsGeometry(cols, doors, hollow);
      if (stems) outside.push(stems);
    } else if (thick > 0) outside.push(faceGeometry(cols, doors, (c, y) => outer(c, y, thick, up), heightOut(up), true));
    // Under the ground there is no outside to see between the stems: earth stands behind them.
    const earth = woven && map.light === "torches" ? faceGeometry(cols, doors, (c, y) => outer(c, y, Math.max(thick, 0.6), up), heightOut(up), true) : null;
    const lips = thick > 0 ? lipGeometry(cols, doors, thick, up) : null;
    if (lips) outside.push(lips);
    const trunk = outside.length ? mergeGeometries(outside) : null;
    const cut = thick > 0 && !woven ? cutGeometry(cols, thick, up) : null;
    const { glass, lip } = windows(cols, plan, hollow);
    const floor = hollow.boards ? fan(plan, cols, 0.035, 0.4) : null;
    const roof = hollow.roof ? fan(plan, cols, hollow.h + 0.05, thick + 0.3) : null;
    // The near side drops to a low rim, wherever on the screen it is.
    const see = { above: up + 0.3, size: 4, crisp: true };
    const barked = (colour: string) => new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, normalScale: new THREE.Vector2(2.2, 2.2), roughness: 1, side: THREE.DoubleSide, color: colour });
    // Under a roof the wall and the floor see little of the sky: the lamps are what light them.
    const dim = <T extends THREE.Material>(m: T) => (hollow.roof ? shade(m, 0.22) : m);
    const mats = {
      wood: seeThrough(dim(moss(barked("#a69c8f"), hollow.roof ? 0.15 : 0.45)), see),
      // A woven wall is seen from inside as much as from out: half in the room's shade.
      trunk: seeThrough(woven && hollow.roof ? shade(moss(barked("#a69c8f"), 0.4), 0.5) : moss(barked("#a69c8f"), 0.5), see),
      cut: seeThrough(new THREE.MeshStandardMaterial({ map: wood.map, normalMap: wood.normalMap, roughness: 0.9, side: THREE.DoubleSide, color: "#b08e66" }), see),
      dark: seeThrough(new THREE.MeshStandardMaterial({ color: "#17110d", roughness: 1, side: THREE.DoubleSide }), see),
      earth: seeThrough(new THREE.MeshStandardMaterial({ normalMap: bark.normalMap, normalScale: new THREE.Vector2(1.4, 1.4), color: "#2b2019", roughness: 1, side: THREE.DoubleSide }), see),
      sky: seeThrough(new THREE.MeshStandardMaterial({ color: "#000000", emissive: DAY.clone(), emissiveIntensity: 0.9, roughness: 1, side: THREE.DoubleSide, fog: false }), see),
      // Boards worn dark by a great many feet.
      floor: dim(new THREE.MeshStandardMaterial({ map: wood.map, normalMap: wood.normalMap, roughnessMap: wood.roughnessMap, roughness: 0.82, color: "#8f7a66" })),
      // Never drawn: it is only there to keep the sun off the room.
      roof: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }),
    };
    return { wall, trunk, earth, cut, glass, lip, floor, roof, mats };
  }, [map, hollow, bark, wood]);
  useEffect(
    () => () => {
      if (!built) return;
      for (const g of [built.wall, built.trunk, built.earth, built.cut, built.glass, built.lip, built.floor, built.roof]) g?.dispose();
      Object.values(built.mats).forEach((m) => m.dispose());
    },
    [built],
  );
  // The openings show the hour outside.
  const panes = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const sky = panes.current?.material as THREE.MeshStandardMaterial | undefined;
    if (!sky) return;
    const day = grove.day.value;
    sky.emissive.copy(NIGHT).lerp(DAY, Math.min(1, day * 1.15));
    sky.emissiveIntensity = 0.4 + 0.5 * day;
  });
  if (!built) return null;
  const click = (e: { stopPropagation: () => void; point: THREE.Vector3 }) => {
    e.stopPropagation();
    onClick(e.point);
  };
  return (
    <group position={[0, hollow.up, 0]}>
      {built.wall && <mesh geometry={built.wall} material={built.mats.wood} receiveShadow />}
      {built.trunk && <mesh geometry={built.trunk} material={built.mats.trunk} castShadow={hollow.roof} receiveShadow />}
      {built.earth && <mesh geometry={built.earth} material={built.mats.earth} />}
      {built.cut && <mesh geometry={built.cut} material={built.mats.cut} receiveShadow />}
      {built.lip && <mesh geometry={built.lip} material={built.mats.dark} />}
      {built.glass && <mesh ref={panes} geometry={built.glass} material={built.mats.sky} />}
      {built.floor && <mesh geometry={built.floor} material={built.mats.floor} receiveShadow onClick={click} />}
      {built.roof && <mesh geometry={built.roof} material={built.mats.roof} castShadow />}
    </group>
  );
}
