import { useGLTF } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

import { modelUrl } from "../assets";
import type { MapDef } from "../maps";
import { landAt, toWorld } from "../maps";
import { useQuality } from "../quality";
import { grassTexture } from "./leafArt";
import type { GroundPlan } from "./plan";
import { noise2, rnd, translucent, upLit, wind } from "./shader";

/**
 * What grows on the ground (Plan 149): grass wherever the plan is not bare
 * earth, and ferns, bushes and mossed stones where the picture is leafy, round
 * the feet of things, and out past the edge of the map.
 *
 * The grass is a drawn tuft on crossed cards, a few thousand of them in one
 * draw call. The plants and stones are photoscans (Poly Haven, CC0), each kind
 * drawn once however many stand.
 */
const SPACING = 0.2;
const MARGIN = 16;

function Grass({ map, plan, around }: { map: MapDef; plan: GroundPlan; around: boolean }) {
  const { fast } = useQuality();
  const built = useMemo(() => {
    const tex = grassTexture(3);
    const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.36, side: THREE.DoubleSide, roughness: 0.92, metalness: 0 });
    upLit(mat);
    translucent(mat, 0.1);
    wind(mat, "blade", 0.16, 1.7);

    // Two cards crossed, foot at the origin, lit as the ground is.
    const card = () => {
      const g = new THREE.PlaneGeometry(1, 1, 1, 2);
      g.translate(0, 0.5, 0);
      return g;
    };
    const a = card();
    const b = card();
    b.rotateY(Math.PI / 2);
    const c = card();
    c.rotateY(Math.PI / 4);
    const pos: number[] = [];
    const uv: number[] = [];
    const nor: number[] = [];
    const idx: number[] = [];
    let base = 0;
    c.dispose();
    for (const g of [a, b]) {
      const p = g.attributes.position as THREE.BufferAttribute;
      const t = g.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i));
        uv.push(t.getX(i), t.getY(i));
        nor.push(0, 1, 0);
      }
      for (let i = 0; i < g.index!.count; i++) idx.push(base + g.index!.getX(i));
      base += p.count;
      g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    geo.setIndex(idx);

    const step = fast ? SPACING * 1.8 : SPACING;
    const nx = Math.ceil((map.w + MARGIN * 2) / step);
    const nz = Math.ceil((map.h + MARGIN * 2) / step);
    const mats: THREE.Matrix4[] = [];
    const tints: THREE.Color[] = [];
    const dummy = new THREE.Object3D();
    // Fresh greens (Plan 164): spring grass, with gold where it is dry and a blue-green where it is deep.
    const lush = new THREE.Color("#8fc476");
    const dry = new THREE.Color("#c9c070");
    const deep = new THREE.Color("#5c9868");
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const x = -map.w / 2 - MARGIN + (i + rnd(k, 1)) * step;
        const z = -map.h / 2 - MARGIN + (j + rnd(k, 2)) * step;
        const u = x / map.w + 0.5;
        const v = z / map.h + 0.5;
        const out = Math.max(0, -u, u - 1, -v, v - 1) * Math.max(map.w, map.h);
        if (around && out <= 0) continue;
        // Thinner the farther out it is: nobody looks closely at the far wood.
        if (out > 0 && rnd(k, 3) < Math.min(0.8, out / (MARGIN * 0.9))) continue;
        const bare = plan.bare(u, v);
        const clump = noise2(x * 0.45, z * 0.45, 11);
        if (bare > 0.3 + 0.25 * rnd(k, 4)) continue;
        if (clump < 0.16) continue;
        const tall = (0.13 + 0.26 * clump * clump + 0.12 * rnd(k, 5)) * (1 - bare * 1.6) * (out > 0 ? 1.4 : 1);
        if (tall < 0.07) continue;
        dummy.position.set(x, -0.02 + landAt(map, u, v), z);
        dummy.rotation.set(0, rnd(k, 6) * Math.PI, 0);
        dummy.scale.set(0.34 + 0.3 * rnd(k, 7), tall, 0.34 + 0.3 * rnd(k, 7));
        dummy.updateMatrix();
        mats.push(dummy.matrix.clone());
        const drift = noise2(x * 0.18, z * 0.18, 12);
        tints.push(lush.clone().lerp(drift > 0.5 ? dry : deep, Math.abs(drift - 0.5) * 1.5).multiplyScalar(0.85 + 0.3 * rnd(k, 8)));
      }
    }
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
    mesh.count = mats.length;
    mats.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, tints[i]);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    return { mesh, mat, tex, geo };
  }, [map, plan, fast, around]);
  useEffect(
    () => () => {
      built.mat.dispose();
      built.tex.dispose();
      built.geo.dispose();
    },
    [built],
  );
  return <primitive object={built.mesh} />;
}

/** One world unit is five feet; the scans are in metres. */
const METRE = 1 / 1.524;

interface Spot {
  x: number;
  z: number;
  y?: number;
  turn: number;
  scale: number;
  kind: number;
}

/** A photoscanned set (several small things in one file), each of its pieces instanced wherever `spots` puts it. */
function Scatter({ model, spots, shadow = true, sway = 0 }: { model: string; spots: Spot[]; shadow?: boolean; sway?: number }) {
  const { scene } = useGLTF(modelUrl(model));
  const built = useMemo(() => {
    const kinds: THREE.Mesh[] = [];
    scene.updateMatrixWorld(true);
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) kinds.push(o as THREE.Mesh);
    });
    const made: THREE.Material[] = [];
    const meshes = kinds.map((src, k) => {
      const mine = spots.filter((s) => s.kind % kinds.length === k);
      const mat = (src.material as THREE.MeshStandardMaterial).clone();
      if (mat.map && (mat.transparent || mat.alphaTest > 0)) {
        mat.transparent = false;
        mat.alphaTest = 0.45;
        mat.side = THREE.DoubleSide;
        translucent(mat, 0.16);
        if (sway > 0) wind(mat, "stem", sway, 1.2);
      }
      made.push(mat);
      const mesh = new THREE.InstancedMesh(src.geometry, mat, Math.max(1, mine.length));
      mesh.count = mine.length;
      const dummy = new THREE.Object3D();
      // The piece's own turn and scale inside its file, without where it was laid out on the sheet.
      const own = new THREE.Matrix4().extractRotation(src.matrixWorld);
      const ownScale = new THREE.Vector3().setFromMatrixScale(src.matrixWorld);
      own.scale(ownScale);
      mine.forEach((s, i) => {
        dummy.position.set(s.x, s.y ?? 0, s.z);
        dummy.rotation.set(0, s.turn, 0);
        dummy.scale.setScalar(s.scale * METRE);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix.clone().multiply(own));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      return mesh;
    });
    return { meshes, made };
  }, [scene, spots, shadow, sway]);
  useEffect(() => () => built.made.forEach((m) => m.dispose()), [built]);
  return (
    <>
      {built.meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}

/** Where the plants and stones go. Worked out once from the plan; the same every time. */
function useSpots(map: MapDef, plan: GroundPlan, fast: boolean, around: boolean) {
  return useMemo(() => {
    const ferns: Spot[] = [];
    const bushes: Spot[] = [];
    const sprigs: Spot[] = [];
    const stones: Spot[] = [];
    const tries = fast ? 700 : 1900;
    const clearOf = (x: number, z: number) => {
      // Not on a floor's footprint, nor inside a trunk.
      const u = x / map.w + 0.5;
      const v = z / map.h + 0.5;
      if (plan.bare(u, v) > 0.55) return false;
      for (const t of [...(map.trunks ?? []), ...(map.trees ?? [])]) {
        const [tx, tz] = toWorld(map, t.u, t.v);
        if (Math.hypot(x - tx, z - tz) < t.r * 1.9) return false;
      }
      for (const r of map.rocks ?? []) {
        const [rx, rz] = toWorld(map, r.u, r.v);
        if (Math.hypot(x - rx, z - rz) < r.r) return false;
      }
      return true;
    };
    for (let i = 0; i < tries; i++) {
      const x = (rnd(i, 71) - 0.5) * (map.w + MARGIN * 1.6);
      const z = (rnd(i, 72) - 0.5) * (map.h + MARGIN * 1.6);
      const u = x / map.w + 0.5;
      const v = z / map.h + 0.5;
      const inside = u > 0 && u < 1 && v > 0 && v < 1;
      if (around && inside) continue;
      const leafy = inside ? plan.leafy(u, v) : 0.5 + 0.4 * noise2(x * 0.2, z * 0.2, 14);
      const patch = noise2(x * 0.3, z * 0.3, 15);
      if (!clearOf(x, z)) continue;
      const roll = rnd(i, 73);
      // On the map itself only where the picture is leafy, so the open ground stays open for the table.
      const want = inside ? leafy * 1.5 * patch : 0.25 + leafy * 0.6;
      if (roll > want) continue;
      const spot = { x, z, turn: rnd(i, 74) * Math.PI * 2, scale: 0.8 + rnd(i, 75) * 0.9, kind: Math.floor(rnd(i, 76) * 97) };
      const pick = rnd(i, 77);
      if (pick < 0.52) ferns.push({ ...spot, scale: spot.scale * 1.25 });
      else if (pick < 0.7 && (!inside || leafy > 0.55)) bushes.push({ ...spot, scale: spot.scale * 0.8, y: 0.12 });
      else if (pick < 0.92) sprigs.push({ ...spot, scale: spot.scale * 1.7 });
      else stones.push({ ...spot, scale: spot.scale * 0.5, y: 0.1 });
    }
    // Ferns crowd the feet of the great trunk and of the trees beyond.
    for (const t of around ? [] : (map.trunks ?? [])) {
      const [tx, tz] = toWorld(map, t.u, t.v);
      const n = 26;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rnd(i, 81) * 0.3;
        // Leave the doorway clear.
        if (t.gapAt !== undefined && Math.abs(Math.atan2(Math.sin(a - t.gapAt), Math.cos(a - t.gapAt))) < t.gapWide * 0.8) continue;
        const d = t.r * (1.75 + rnd(i, 82) * 0.7);
        ferns.push({ x: tx + Math.sin(a) * d, z: tz + Math.cos(a) * d, turn: rnd(i, 83) * 6.28, scale: 0.9 + rnd(i, 84) * 0.9, kind: i });
      }
    }
    // A few ferns at the foot of each standing tree.
    for (const [k, t] of (around ? [] : (map.trees ?? [])).entries()) {
      const [tx, tz] = toWorld(map, t.u, t.v);
      for (let i = 0; i < 5; i++) {
        const a = rnd(i, 85 + k) * Math.PI * 2;
        const d = t.r * 2.2 + 0.25 + rnd(i, 86 + k) * 0.5;
        ferns.push({ x: tx + Math.sin(a) * d, z: tz + Math.cos(a) * d, turn: rnd(i, 87 + k) * 6.28, scale: 0.8 + rnd(i, 88 + k) * 0.8, kind: i + k });
      }
    }
    // Everything stands on the land, wherever it rises and falls.
    const onLand = (list: Spot[]) => (map.rises?.length ? list.map((s) => ({ ...s, y: (s.y ?? 0) + landAt(map, s.x / map.w + 0.5, s.z / map.h + 0.5) })) : list);
    return { ferns: onLand(ferns), bushes: onLand(bushes), sprigs: onLand(sprigs), stones: onLand(stones) };
  }, [map, plan, fast, around]);
}

export function Plants({ map, plan, around = false }: { map: MapDef; plan: GroundPlan; /** Only outside the picture. */ around?: boolean }) {
  const { fast } = useQuality();
  const spots = useSpots(map, plan, fast, around);
  return (
    <>
      <Scatter model="fern_02" spots={spots.ferns} shadow={!fast} sway={0.03} />
      <Scatter model="shrub_03" spots={spots.sprigs} shadow={false} sway={0.02} />
      {!fast && <Scatter model="shrub_02" spots={spots.bushes} sway={0.025} />}
      {!fast && <Scatter model="rock_moss_set_01" spots={spots.stones} />}
    </>
  );
}

export function Undergrowth({ map, plan, around = false }: { map: MapDef; plan: GroundPlan; /** Only outside the picture. */ around?: boolean }) {
  return <Grass map={map} plan={plan} around={around} />;
}
