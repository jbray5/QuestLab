import { useEffect, useMemo } from "react";
import * as THREE from "three";

import type { MapDef, Trunk } from "../maps";
import { landAt, toWorld } from "../maps";
import { usePbr } from "../materials";
import { useQuality } from "../quality";
import { at, limbGeometry, mergeGeometries } from "./geom";
import { moss, noise2, rnd, seeThrough } from "./shader";

/**
 * What grows (Plan 149): a great trunk with its foot flared into the ground,
 * hollow where the map gives it a doorway; its boughs; the lengths of living
 * wood that run across the ground from it; and the trees that stand beyond the
 * map and close the view.
 */
const TURNS = 6; // times the bark texture wraps the trunk

/** How far a point on the trunk's skin is from its axis. */
function skin(t: Trunk, angle: number, y: number, seed: number): number {
  const taper = 0.76 + 0.24 * Math.exp(-y / 5);
  const flare = 0.5 * Math.exp(-y / 0.65) + 0.2 * Math.exp(-y / 2.4);
  // The foot is not round: it runs out in toes, the way a great tree grips the ground.
  const toe = Math.pow(Math.max(0, 0.5 + 0.5 * Math.sin(angle * 7 + seed * 2.1 + 0.6 * Math.sin(angle * 3 + seed))), 2.2);
  const ridge = 0.04 * Math.sin(angle * 13 + 1.3 * Math.sin(y * 0.5 + seed)) + 0.07 * (noise2(angle * 3.2 + seed, y * 0.55, 7) - 0.5) + 0.03 * (noise2(angle * 9, y * 1.6, 8) - 0.5);
  return t.r * taper * (1 + flare * (0.3 + 0.95 * toe)) * (1 + ridge);
}

/** Half the doorway's width, in radians, at a height. Zero above its top. */
function gapHalf(t: Trunk, y: number): number {
  if (t.gapAt === undefined || y >= t.gapHigh) return 0;
  return (t.gapWide / 2) * Math.sqrt(1 - (y / t.gapHigh) * (y / t.gapHigh));
}

function angleFrom(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

function trunkGeometry(t: Trunk, seed: number, around = 96, rings = 44, turns = TURNS, tall = 2.4): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const heights = Array.from({ length: rings + 1 }, (_, j) => -0.25 + (t.h + 0.25) * Math.pow(j / rings, 1.7));
  for (let j = 0; j <= rings; j++) {
    const y = heights[j];
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2;
      const r = skin(t, a, Math.max(0, y), seed);
      // 0 faces down the picture (+z); a quarter turn faces right (+x).
      pos.push(Math.sin(a) * r, y, Math.cos(a) * r);
      uv.push((i / around) * turns, y / tall);
    }
  }
  const ring = around + 1;
  for (let j = 0; j < rings; j++) {
    const yMid = (heights[j] + heights[j + 1]) / 2;
    const half = gapHalf(t, Math.max(0, yMid));
    for (let i = 0; i < around; i++) {
      const aMid = ((i + 0.5) / around) * Math.PI * 2;
      if (half > 0 && angleFrom(aMid, t.gapAt ?? 0) < half) continue;
      const a = j * ring + i;
      const b = a + ring;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  // A cap, so nothing looks down a pipe.
  const centre = pos.length / 3;
  pos.push(0, t.h + 0.6, 0);
  uv.push(0.5, 0.5);
  const top = rings * ring;
  for (let i = 0; i < around; i++) idx.push(top + i, top + i + 1, centre);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // The seam column shares its position with column 0: give both the same normal.
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let j = 0; j <= rings; j++) {
    const a = j * ring;
    const b = a + around;
    const x = n.getX(a) + n.getX(b);
    const y = n.getY(a) + n.getY(b);
    const z = n.getZ(a) + n.getZ(b);
    const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l);
    n.setXYZ(b, x / l, y / l, z / l);
  }
  return g;
}

/** The thick lip of the doorway, and the boughs. */
function trunkLimbs(t: Trunk, seed: number, spread = 1): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  if (t.gapAt !== undefined) {
    const lip: THREE.Vector3[] = [];
    const n = 14;
    for (let i = 0; i <= n; i++) {
      const k = (i / n) * 2 - 1;
      const a = t.gapAt + k * (t.gapWide / 2) * 1.04;
      const y = t.gapHigh * Math.sqrt(Math.max(0, 1 - k * k));
      const r = skin(t, a, y, seed) * 0.97;
      lip.push(new THREE.Vector3(Math.sin(a) * r, y - (i === 0 || i === n ? 0.2 : 0), Math.cos(a) * r));
    }
    parts.push(limbGeometry(lip, 0.3, 0.3, { radial: 9, grain: 1.2, seed: seed + 3, knots: 0.2, closed: true }));
  }
  for (let i = 0; i < t.boughs; i++) {
    const a = (i / t.boughs) * Math.PI * 2 + (rnd(i, seed + 11) - 0.5) * 0.7;
    const y0 = t.h * (0.42 + 0.4 * rnd(i, seed + 12));
    const out = (d: number, up: number) => new THREE.Vector3(Math.sin(a + (rnd(i, seed + d) - 0.5) * 0.5) * d, y0 + up, Math.cos(a + (rnd(i, seed + d) - 0.5) * 0.5) * d);
    const reach = (9 + rnd(i, seed + 13) * 7) * spread;
    parts.push(
      limbGeometry([out(t.r * 0.3, -0.4), out(t.r + 1.2, 0.8), out(reach * 0.45, 2.2), out(reach * 0.75, 3.0), out(reach, 2.4)], t.r * 0.34, 0.07, {
        radial: 9,
        grain: 1.6,
        seed: seed + 20 + i,
        knots: 0.18,
      }),
    );
  }
  return parts.length ? mergeGeometries(parts) : null;
}

function GreatTrunk({ map, trunk, index }: { map: MapDef; trunk: Trunk; index: number }) {
  const bark = usePbr("bark", [1, 1]);
  const [x, z] = toWorld(map, trunk.u, trunk.v);
  const { shell, limbs } = useMemo(() => ({ shell: trunkGeometry(trunk, index + 1), limbs: trunkLimbs(trunk, index + 1) }), [trunk, index]);
  const mat = useMemo(
    () =>
      // The foot always stands; only what rises above head height steps out of the camera's way.
      seeThrough(
        moss(
          new THREE.MeshStandardMaterial({
            map: bark.map,
            normalMap: bark.normalMap,
            roughnessMap: bark.roughnessMap,
            normalScale: new THREE.Vector2(1.6, 1.6),
            roughness: 1,
            side: THREE.DoubleSide,
            color: "#a89f93",
          }),
          0.5,
        ),
        { above: 4.6, size: 0.8 },
      ),
    [bark],
  );
  useEffect(
    () => () => {
      shell.dispose();
      limbs?.dispose();
      mat.dispose();
    },
    [shell, limbs, mat],
  );
  return (
    <group position={[x, 0, z]}>
      <mesh geometry={shell} material={mat} castShadow receiveShadow />
      {limbs && <mesh geometry={limbs} material={mat} castShadow receiveShadow />}
    </group>
  );
}

/** The lengths of living wood the map lays across the ground and through the air. */
function Limbs({ map }: { map: MapDef }) {
  const bark = usePbr("bark", [1, 1]);
  const geo = useMemo(() => {
    const parts = (map.limbs ?? []).map((l, i) => {
      // One lying on the ground is sunk a little into it and is wider than it is tall.
      const lying = l.pts.every((p) => p[2] <= 0.01);
      const pts = l.pts.map(([u, v, y], k) => {
        const r = l.r0 + (l.r1 - l.r0) * (k / (l.pts.length - 1));
        // It dives under and comes up again along its length, and goes to ground at its end.
        const end = k / (l.pts.length - 1);
        return at(map, u, v, lying ? landAt(map, u, v) + r * (0.3 - 0.55 * Math.max(0, end - 0.75) * 4) + 0.22 * r * (noise2(u * 23, v * 23, i) - 0.5) : y);
      });
      return limbGeometry(pts, l.r0 * (lying ? 1.25 : 1), l.r1, { radial: 10, squash: lying ? 0.62 : 1, grain: 1.3, seed: 60 + i, knots: lying ? 0.36 : 0.2, closed: true });
    });
    return parts.length ? mergeGeometries(parts) : null;
  }, [map]);
  const roofed = map.hollow?.roof ? (map.hollow.up ?? 0) + map.hollow.h * 0.7 : null;
  const mat = useMemo(
    () =>
      // What lies on the ground always stands; a bough overhead steps out of the camera's way.
      seeThrough(moss(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, normalScale: new THREE.Vector2(1.5, 1.5), roughness: 1, color: "#9d9387" }), 0.62, "#34421a"), {
        // Under a roof the boughs are the ceiling's, and the ceiling is lower.
        above: roofed === null ? 4.6 : Math.min(4.6, roofed),
        size: 4,
      }),
    [bark, roofed],
  );
  useEffect(() => () => geo?.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);
  if (!geo) return null;
  return <mesh geometry={geo} material={mat} castShadow receiveShadow />;
}

/**
 * The ordinary trees that stand on the map (Plan 152): each a lighter cut of the great trunk, with a few
 * boughs, rising into the leaves overhead. All of them are one piece of bark and one draw.
 */
function Standing({ map }: { map: MapDef }) {
  const bark = usePbr("bark", [1, 1]);
  const geo = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    (map.trees ?? []).forEach((tree, i) => {
      const t: Trunk = { u: tree.u, v: tree.v, r: tree.r, h: tree.h, gapWide: 0, gapHigh: 0, boughs: 3 + Math.floor(rnd(i, 41) * 3) };
      const [x, z] = toWorld(map, tree.u, tree.v);
      const y = landAt(map, tree.u, tree.v);
      const turn = rnd(i, 42) * Math.PI * 2;
      // The bark is cut for a trunk rooms wide: on an ordinary tree it goes round several times and
      // runs shorter, so its plates come out the width of a hand and not of a door.
      const wraps = Math.max(2, Math.round(tree.r * 7));
      const shell = trunkGeometry(t, 100 + i, 22, 16, wraps, (Math.PI * 2 * tree.r) / wraps);
      const limbs = trunkLimbs(t, 100 + i, Math.min(1, 0.3 + tree.r * 0.5));
      // No tree stands quite straight.
      const lean = 0.035 * rnd(i, 43);
      const leanTo = rnd(i, 44) * Math.PI * 2;
      for (const g of limbs ? [shell, limbs] : [shell]) {
        g.rotateX(lean);
        g.rotateY(leanTo);
        g.rotateY(turn);
        g.translate(x, y, z);
        parts.push(g);
      }
    });
    return parts.length ? mergeGeometries(parts) : null;
  }, [map]);
  const mat = useMemo(
    () =>
      seeThrough(moss(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 1, side: THREE.DoubleSide, color: "#a89f93" }), 0.2), {
        // A tree in the camera's way is cut down to its stump, so the road behind it can be seen.
        above: 0.25,
        size: 1.5,
        crisp: true,
      }),
    [bark],
  );
  useEffect(() => () => geo?.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);
  if (!geo) return null;
  return <mesh geometry={geo} material={mat} castShadow receiveShadow />;
}

/** Trees beyond the map: bare columns of bark into the haze, so the place has depth and no horizon. */
function Woods({ map, count }: { map: MapDef; count: number }) {
  const bark = usePbr("bark", [1, 1]);
  const { fast } = useQuality();
  const n = fast ? Math.ceil(count / 2) : count;
  const geo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.3, 0.52, 34, 10, 6, true);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 12);
    g.translate(0, 16.5, 0);
    return g;
  }, []);
  const mat = useMemo(
    () => seeThrough(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, roughness: 1, color: "#8e867b" }), { above: 1.5 }),
    [bark],
  );
  const mesh = useMemo(() => {
    const m = new THREE.InstancedMesh(geo, mat, n);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < n; i++) {
      // Round the map, a few rows deep, never on it.
      const a = (i / n) * Math.PI * 2 + rnd(i, 21) * 0.5;
      const beyond = 4 + Math.pow(rnd(i, 22), 1.3) * 26;
      const ex = map.w / 2 + beyond;
      const ez = map.h / 2 + beyond;
      // A point on the rounded box that distance outside the map.
      const cx = Math.cos(a);
      const sz = Math.sin(a);
      const k = 1 / Math.max(Math.abs(cx) / ex, Math.abs(sz) / ez);
      dummy.position.set(cx * k, -0.4, sz * k);
      const s = 0.7 + rnd(i, 23) * 1.3;
      dummy.scale.set(s, 0.8 + rnd(i, 24) * 0.5, s);
      dummy.rotation.set((rnd(i, 25) - 0.5) * 0.09, rnd(i, 26) * Math.PI * 2, (rnd(i, 27) - 0.5) * 0.09);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    m.castShadow = false;
    m.receiveShadow = true;
    m.frustumCulled = false;
    return m;
  }, [geo, mat, n, map.w, map.h]);
  useEffect(
    () => () => {
      geo.dispose();
      mat.dispose();
    },
    [geo, mat],
  );
  return <primitive object={mesh} />;
}

export function Trees({ map }: { map: MapDef }) {
  return (
    <>
      {(map.trunks ?? []).map((t, i) => (
        <GreatTrunk key={i} map={map} trunk={t} index={i} />
      ))}
      {!!map.limbs?.length && <Limbs map={map} />}
      {!!map.trees?.length && <Standing map={map} />}
      {!!map.woods && <Woods map={map} count={map.woods} />}
    </>
  );
}
