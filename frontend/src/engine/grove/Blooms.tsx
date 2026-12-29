import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { MapDef } from "../maps";
import { insideWall, landAt, toWorld } from "../maps";
import { useQuality } from "../quality";
import { mergeGeometries, wallPlan, wallPoint } from "./geom";
import { glowTexture } from "./leafArt";
import type { GroundPlan } from "./plan";
import { rockAt } from "./rockPlan";
import { grove, noise2, patch, rnd, translucent, upLit, wind } from "./shader";

/**
 * What flowers on the ground (Plan 164): drifts of wildflowers through the
 * grass, and mushrooms at the feet of trees, boulders and the great wall.
 *
 * None of it is scanned or drawn: each is a couple of dozen triangles built here, coloured
 * in its vertices and drawn once per kind however many stand. They are larger
 * than life on purpose. A true flower is smaller than a pixel from where the
 * table is seen; these are the size a painter would make them.
 *
 * Two mushrooms. One is the red cap with pale spots. The other is slender and
 * pale blue, and gives off its own light: a glimmer by day, and by night a
 * glow that pools on the ground round it.
 *
 * Where the sky does not reach there are no flowers, and it is always the pale
 * one's hour: a few crowds of them stand at the foot of the wall, of wood or of
 * rock, and glow at any time of day.
 */
const TAU = Math.PI * 2;
/** How far past the picture the flowers go on. */
const MARGIN = 9;
/** Petals and middle of each flower in the drifts. */
const FLOWERS: [string, string][] = [
  ["#f1ecdd", "#f2b530"],
  ["#f2cd45", "#e0801f"],
  ["#f08db6", "#f6e6b8"],
  ["#7c9ff0", "#ece8f6"],
];
/** The light the pale mushroom gives off. */
const GLOW = "#49dcff";
/** How far gone the day counts as where the sky does not reach: the glow there is held a little under a full night's. */
const DEEP = 0.8;

interface Spot {
  x: number;
  y: number;
  z: number;
  turn: number;
  scale: number;
}

function paint<T extends THREE.BufferGeometry>(g: T, colour: string): T {
  const c = new THREE.Color(colour);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return g;
}

/** A flower one unit tall: a stem of two crossed blades, five petals and a middle. Every face is lit as the ground is. */
function flower(petal: string, heart: string): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (pts: number[][], colour: THREE.Color) => {
    for (const p of pts) {
      pos.push(p[0], p[1], p[2]);
      col.push(colour.r, colour.g, colour.b);
    }
  };
  const green = new THREE.Color("#5d9438");
  const wide = 0.03;
  for (const [dx, dz] of [
    [wide, 0],
    [0, wide],
  ]) {
    tri(
      [
        [-dx, 0, -dz],
        [dx, 0, dz],
        [dx, 0.98, dz],
        [-dx, 0, -dz],
        [dx, 0.98, dz],
        [-dx, 0.98, -dz],
      ],
      green,
    );
  }
  const P = new THREE.Color(petal);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    const at = (out: number, side: number, y: number) => [Math.cos(a) * out - Math.sin(a) * side, y, Math.sin(a) * out + Math.cos(a) * side];
    // A rounded petal, wide enough to touch its neighbours: a daisy, not a pinwheel.
    const root = at(0.06, 0, 1);
    const left = at(0.3, -0.21, 1.07);
    const farLeft = at(0.56, -0.13, 1.04);
    const farRight = at(0.56, 0.13, 1.04);
    const right = at(0.3, 0.21, 1.07);
    tri([root, left, farLeft, root, farLeft, farRight, root, farRight, right], P);
  }
  const H = new THREE.Color(heart);
  for (let i = 0; i < 5; i++) {
    const a0 = (i / 5) * TAU + 0.3;
    const a1 = ((i + 1) / 5) * TAU + 0.3;
    tri([[Math.cos(a0) * 0.14, 1.03, Math.sin(a0) * 0.14], [Math.cos(a1) * 0.14, 1.03, Math.sin(a1) * 0.14], [0, 1.12, 0]], H);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill([0, 1, 0]).flat(), 3));
  return g;
}

/** The red cap, one unit across: a pale stem, a dome, the gills under it and four spots. */
function redCap(): THREE.BufferGeometry {
  const stem = paint(new THREE.CylinderGeometry(0.1, 0.15, 0.6, 7, 1, true).translate(0, 0.3, 0), "#f1e6cf");
  const cap = paint(new THREE.SphereGeometry(0.5, 10, 4, 0, TAU, 0, Math.PI / 2).scale(1, 0.66, 1).translate(0, 0.56, 0), "#cc4129");
  const under = paint(new THREE.CircleGeometry(0.5, 10).rotateX(Math.PI / 2).translate(0, 0.56, 0), "#ead9bd");
  const spots = [0, 1, 2, 3].map((i) => {
    const a = i * 1.7 + 0.4;
    const tilt = i === 0 ? 0.15 : 0.75 + 0.2 * (i % 2);
    return paint(
      new THREE.SphereGeometry(0.085, 5, 2)
        .scale(1, 0.4, 1)
        .translate(0.5 * Math.sin(tilt) * Math.cos(a), 0.57 + 0.33 * Math.cos(tilt), 0.5 * Math.sin(tilt) * Math.sin(a)),
      "#fdf5e2",
    );
  });
  return mergeGeometries([stem, cap, under, ...spots]);
}

/** The pale one, a unit tall: a thin stem and a bell of a cap. Its vertex colours are also how brightly each part shines. */
function paleCap(): THREE.BufferGeometry {
  const stem = paint(new THREE.CylinderGeometry(0.05, 0.07, 0.66, 5, 1, true).translate(0, 0.33, 0), "#4c6f78");
  const cap = paint(new THREE.SphereGeometry(0.3, 9, 3, 0, TAU, 0, Math.PI / 2).scale(1, 1.3, 1).translate(0, 0.6, 0), "#c6f1ff");
  const under = paint(new THREE.CircleGeometry(0.3, 9).rotateX(Math.PI / 2).translate(0, 0.6, 0), "#6fa8b8");
  return mergeGeometries([stem, cap, under]);
}

/** Shine with the vertex colours, a little by day and fully by night. `day` is the daylight it goes by. */
function shines<T extends THREE.Material>(mat: T, tint: string, day: { value: number }): T {
  const c = new THREE.Color(tint);
  return patch(mat, `shine:${tint}`, (shader) => {
    shader.uniforms.uDay = day;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform float uDay;\nvoid main() {")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>\n  totalEmissiveRadiance += vColor.rgb * vec3(${c.r.toFixed(3)}, ${c.g.toFixed(3)}, ${c.b.toFixed(3)}) * (0.2 + 2.2 * (1.0 - uDay));`,
      );
  });
}

function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, spots: Spot[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, spots.length));
  mesh.count = spots.length;
  const dummy = new THREE.Object3D();
  spots.forEach((s, i) => {
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, s.turn, 0);
    dummy.scale.setScalar(s.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface Spots {
  flowers: Spot[][];
  red: Spot[];
  pale: Spot[];
  pools: Spot[];
}

/**
 * Mushrooms stand in small crowds on one side of a thing's foot. This gives the means of standing one:
 * round a middle, `far` from it, wherever `ok` allows, with `glow` the chance that the crowd is the pale kind.
 */
function crowds(map: MapDef, into: Spots, ok: (x: number, z: number) => boolean, glow: number) {
  return (cx: number, cz: number, far: number, seed: number) => {
    const glowing = rnd(seed, 311) < glow;
    const n = 3 + Math.floor(rnd(seed, 312) * (glowing ? 6 : 3));
    const a0 = rnd(seed, 313) * TAU;
    let sx = 0;
    let sz = 0;
    let sy = 0;
    let stood = 0;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i - n / 2) * (0.5 / Math.max(0.6, far)) + (rnd(seed + i, 314) - 0.5) * 0.3;
      const d = far + 0.06 + rnd(seed + i, 315) * 0.38;
      const x = cx + Math.sin(a) * d;
      const z = cz + Math.cos(a) * d;
      if (!ok(x, z)) continue;
      const y = landAt(map, x / map.w + 0.5, z / map.h + 0.5) - 0.015;
      const spot = { x, y, z, turn: rnd(seed + i, 316) * TAU, scale: glowing ? 0.14 + 0.14 * rnd(seed + i, 317) : 0.17 + 0.16 * rnd(seed + i, 317) };
      (glowing ? into.pale : into.red).push(spot);
      sx += x;
      sz += z;
      sy += y;
      stood++;
    }
    if (glowing && stood > 1) into.pools.push({ x: sx / stood, y: sy / stood + 0.05, z: sz / stood, turn: 0, scale: 1.5 + 0.12 * stood });
  };
}

/** Where everything stands. Worked out once from the plan; the same every time. */
function layOut(map: MapDef, plan: GroundPlan, fast: boolean, around: boolean): Spots {
  const spots: Spots = { flowers: FLOWERS.map(() => []), red: [], pale: [], pools: [] };
  const { flowers } = spots;
  const uvOf = (x: number, z: number): [number, number] => [x / map.w + 0.5, z / map.h + 0.5];
  const onMap = (u: number, v: number) => u > 0 && u < 1 && v > 0 && v < 1;
  const feet = [...(map.trunks ?? []), ...(map.trees ?? [])].map((t) => ({ at: toWorld(map, t.u, t.v), r: t.r * 1.7 }));
  const stones = (map.rocks ?? []).map((r) => ({ at: toWorld(map, r.u, r.v), r: r.r }));
  const clear = (x: number, z: number) => [...feet, ...stones].every((f) => Math.hypot(x - f.at[0], z - f.at[1]) > f.r);

  // Flowers: in drifts, each drift mostly of one kind, thinner on the picture so the table stays easy to read.
  const step = fast ? 0.85 : 0.5;
  const nx = Math.ceil((map.w + MARGIN * 2) / step);
  const nz = Math.ceil((map.h + MARGIN * 2) / step);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = -map.w / 2 - MARGIN + (i + rnd(k, 301)) * step;
      const z = -map.h / 2 - MARGIN + (j + rnd(k, 302)) * step;
      const [u, v] = uvOf(x, z);
      const inside = onMap(u, v);
      if (around && inside) continue;
      if (plan.bare(u, v) > 0.2) continue;
      const drift = noise2(x * 0.17, z * 0.17, 41);
      const want = smooth(0.5, 0.74, drift) * 0.8 + 0.025;
      if (rnd(k, 303) > want * (inside ? 0.7 : 1)) continue;
      if (!clear(x, z)) continue;
      const stray = rnd(k, 304) < 0.14;
      const kind = Math.floor((stray ? rnd(k, 305) : (noise2(x * 0.06 + 9, z * 0.06 - 4, 43) * 3.3) % 1) * FLOWERS.length) % FLOWERS.length;
      flowers[kind].push({ x, y: landAt(map, u, v) - 0.01, z, turn: rnd(k, 306) * TAU, scale: 0.15 + 0.1 * rnd(k, 307) });
    }
  }

  // Mushrooms, wherever the ground is not worn bare.
  const crowd = crowds(map, spots, (x, z) => plan.bare(...uvOf(x, z)) <= 0.5, 0.55);
  if (!around) {
    (map.trees ?? []).forEach((t, i) => {
      if (rnd(i, 321) > 0.6) return;
      const [x, z] = toWorld(map, t.u, t.v);
      crowd(x, z, t.r * 1.55, 400 + i * 13);
    });
    (map.trunks ?? []).forEach((t, i) => {
      const [x, z] = toWorld(map, t.u, t.v);
      for (let n = 0; n < 5; n++) crowd(x, z, t.r * 1.6, 900 + i * 71 + n * 13);
    });
    (map.rocks ?? []).forEach((r, i) => {
      if (r.r < 0.5 || rnd(i, 322) > 0.5) return;
      const [x, z] = toWorld(map, r.u, r.v);
      crowd(x, z, r.r * 0.95, 1400 + i * 13);
    });
    // Round the outside of the great wall, clear of its doors.
    const wall = wallPlan(map);
    if (wall && map.hollow && !map.hollow.up) {
      const doors = map.hollow.doors.map((d) => toWorld(map, d.u, d.v));
      const stops = Math.max(6, Math.round((wall.a + wall.b) * 0.9));
      for (let n = 0; n < stops; n++) {
        if (rnd(n, 323) > 0.55) continue;
        const [x, z] = wallPoint(wall, (n / stops) * TAU + rnd(n, 324) * 0.2);
        if (doors.some((d) => Math.hypot(x - d[0], z - d[1]) < 2.2)) continue;
        const away = Math.hypot(x - wall.ox, z - wall.oz) || 1;
        crowd(x + ((x - wall.ox) / away) * 0.9, z + ((z - wall.oz) / away) * 0.9, 0.2, 1900 + n * 13);
      }
    }
  }
  // And a few out in the wood beyond, so the night has lights in it past the edge of the picture.
  for (let n = 0; n < (fast ? 10 : 26); n++) {
    const x = (rnd(n, 331) - 0.5) * (map.w + MARGIN * 2);
    const z = (rnd(n, 332) - 0.5) * (map.h + MARGIN * 2);
    const [u, v] = uvOf(x, z);
    if (onMap(u, v) || !clear(x, z)) continue;
    crowd(x, z, 0.15, 2600 + n * 13);
  }
  return spots;
}

/** Where the pale ones stand in a place the sky does not reach: along the foot of its wall, and nowhere in the middle of the floor. */
function layOutDeep(map: MapDef, fast: boolean): Spots {
  const spots: Spots = { flowers: FLOWERS.map(() => []), red: [], pale: [], pools: [] };
  // A room in living wood: round the inside of its wall, clear of the doors and of the ways down into it.
  const wall = wallPlan(map);
  if (wall && map.hollow) {
    const doors = map.hollow.doors.map((d) => toWorld(map, d.u, d.v));
    const ways = (map.spans ?? []).flatMap((s) => s.pts.map(([u, v]) => ({ at: toWorld(map, u, v), r: s.w / 2 + 1 })));
    const free = (x: number, z: number) => insideWall(wall, x, z, -0.15) && doors.every((d) => Math.hypot(x - d[0], z - d[1]) > 2.4) && ways.every((w) => Math.hypot(x - w.at[0], z - w.at[1]) > w.r);
    const crowd = crowds(map, spots, free, 0.85);
    const stops = Math.max(6, Math.round((wall.a + wall.b) * (fast ? 0.7 : 1.1)));
    for (let n = 0; n < stops; n++) {
      if (rnd(n, 341) > 0.42) continue;
      const [x, z] = wallPoint(wall, (n / stops) * TAU + rnd(n, 342) * 0.25);
      const away = Math.hypot(x - wall.ox, z - wall.oz) || 1;
      crowd(x - ((x - wall.ox) / away) * 0.75, z - ((z - wall.oz) / away) * 0.75, 0.15, 3100 + n * 13);
    }
  }
  // A place cut from rock: here and there along the foot of the rock, a step out from it.
  const rock = map.bedrock;
  if (rock) {
    const at = (x: number, z: number) => rockAt(rock, x / map.w + 0.5, z / map.h + 0.5);
    const onMap = (x: number, z: number) => Math.abs(x) < map.w / 2 - 0.3 && Math.abs(z) < map.h / 2 - 0.3;
    const crowd = crowds(map, spots, (x, z) => onMap(x, z) && at(x, z) < 0.22, 0.85);
    // Walk a fine grid for the rock's edge; keep at most one find to each wide square of floor, and not every one of those.
    const fine = 0.4;
    const wide = fast ? 4 : 3;
    const cols = Math.ceil(map.w / wide);
    const taken = new Set<number>();
    for (let z = -map.h / 2 + fine; z < map.h / 2 - fine; z += fine) {
      for (let x = -map.w / 2 + fine; x < map.w / 2 - fine; x += fine) {
        const f = at(x, z);
        if (f < 0.3 || f > 0.5) continue;
        const square = Math.floor((z + map.h / 2) / wide) * cols + Math.floor((x + map.w / 2) / wide);
        if (taken.has(square)) continue;
        taken.add(square);
        if (rnd(square, 351) > 0.3) continue;
        // Away from the rock, by the way the plan falls.
        const gx = at(x + 0.3, z) - at(x - 0.3, z);
        const gz = at(x, z + 0.3) - at(x, z - 0.3);
        const g = Math.hypot(gx, gz);
        if (g < 0.02) continue;
        const out = 0.55 + rnd(square, 352) * 0.25;
        crowd(x - (gx / g) * out, z - (gz / g) * out, 0.1, 3600 + square * 13);
      }
    }
  }
  return spots;
}

/** Everything in a lay-out, standing: one mesh to each kind, and the light on the ground under the pale ones. */
function Standing({ spots, deep = false }: { spots: Spots; /** The sky does not reach here: the pale ones glow at any hour. */ deep?: boolean }) {
  const built = useMemo(() => {
    const made: { dispose: () => void }[] = [];
    const keep = <T extends { dispose: () => void }>(x: T): T => {
      made.push(x);
      return x;
    };
    const petals = keep(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 }));
    upLit(petals);
    translucent(petals, 0.06);
    wind(petals, "stem", 0.09, 1.5);
    const caps = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0 }));
    const lit = keep(shines(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0 }), GLOW, deep ? { value: 1 - DEEP } : grove.day));
    const tex = keep(glowTexture());
    const pool = keep(new THREE.MeshBasicMaterial({ map: tex, color: GLOW, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false }));
    const meshes = [
      ...FLOWERS.map(([petal, heart], i) => instanced(keep(flower(petal, heart)), petals, spots.flowers[i])),
      instanced(keep(redCap()), caps, spots.red),
      instanced(keep(paleCap()), lit, spots.pale),
    ].filter((m) => m.count > 0);
    const pools = instanced(keep(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), pool, spots.pools);
    pools.receiveShadow = false;
    pools.renderOrder = 4;
    return { meshes, pools, made };
  }, [spots, deep]);
  useEffect(() => () => built.made.forEach((m) => m.dispose()), [built]);
  const onGround = useRef<THREE.InstancedMesh>(null);
  useFrame(() => {
    const pools = onGround.current;
    if (!pools) return;
    // The light on the ground comes up as the day goes.
    // Where there is no day to go it is held low: on a floor with no other light on it, a little is a great deal.
    const night = deep ? 0.4 : 1 - grove.day.value;
    (pools.material as THREE.MeshBasicMaterial).opacity = 0.5 * night;
    pools.visible = night > 0.03;
  });
  return (
    <>
      {built.meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
      <primitive ref={onGround} object={built.pools} />
    </>
  );
}

export function Blooms({ map, plan, around = false }: { map: MapDef; plan: GroundPlan; /** Only outside the picture. */ around?: boolean }) {
  const { fast } = useQuality();
  const spots = useMemo(() => layOut(map, plan, fast, around), [map, plan, fast, around]);
  return <Standing spots={spots} />;
}

/** The pale mushrooms of a place the sky does not reach (see `underground`). */
export function DeepBlooms({ map }: { map: MapDef }) {
  const { fast } = useQuality();
  const spots = useMemo(() => layOutDeep(map, fast), [map, fast]);
  return <Standing spots={spots} deep />;
}
