import { useTexture } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { Canopy, MapDef } from "../maps";
import { insideOutline, landAt, toWorld } from "../maps";
import { useQuality } from "../quality";
import { boughHeading, insideWall, outlineCentre, outlineRadius, sunFrom, wallPlan, wallPoint } from "./geom";
import { shaftTexture, singleLeafTexture, sprayTexture, strandTexture } from "./leafArt";
import { type Free, grove, patch, rnd, seeThrough, translucent, twins, wind } from "./shader";

/**
 * The leaves overhead (Plan 149), and what they do to the place under them.
 *
 * Nobody at the table looks at the canopy; they look at what it does. It
 * breaks the sun into moving patches on the ground, it hangs long strands
 * round the edge of the view, it lets a few shafts of light through, and now
 * and then it lets go of a leaf. All of it steps out of the camera's way.
 *
 * Every card is a spray or a strand of real (photographed, CC0) leaves,
 * composed once in the browser; a few hundred of them are four draw calls.
 */
const SHEET = "/engine/tex/leaves.png";

function leafMaterial(map: THREE.Texture, tint: string, along: Free, reach: number, speed: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.74, metalness: 0, color: tint });
  translucent(m, 0.42);
  wind(m, along, reach, speed);
  seeThrough(m, { near: 6, size: 1.7 });
  // On WebGL the leaves' soft shadow only mottles the ground; the WebGPU renderer lands all of it, so it is thinned to match.
  twins.thinShadow?.(m, Number(new URLSearchParams(window.location.search).get("gpuleaf")) || 0.3);
  return m;
}

/** The same sway for the shadow the card throws, so the light on the ground moves with the leaves. */
function leafShadow(along: Free, reach: number, speed: number): THREE.MeshDepthMaterial {
  return wind(new THREE.MeshDepthMaterial(), along, reach, speed);
}

function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, depth: THREE.Material | null, mats: THREE.Matrix4[], shadow: boolean): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
  mesh.count = mats.length;
  mats.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = shadow;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  if (depth) mesh.customDepthMaterial = depth;
  return mesh;
}

/** Is a world point in one of the canopy's clearings? */
function inClearing(map: MapDef, c: Canopy, x: number, z: number): boolean {
  return c.open.some(([u, v, r]) => {
    const [ox, oz] = toWorld(map, u, v);
    return Math.hypot(x - ox, z - oz) < r;
  });
}

function Leaves({ map, canopy, sheet }: { map: MapDef; canopy: Canopy; sheet: THREE.Texture }) {
  const { fast } = useQuality();
  const tint = canopy.leaf ?? "#b9c98f";
  const built = useMemo(() => {
    const image = sheet.image as HTMLImageElement;
    const sprays = [sprayTexture(image, 1), sprayTexture(image, 5)];
    const strands = [strandTexture(image, 2), strandTexture(image, 7)];
    const centre = map.trunks?.[0] ? toWorld(map, map.trunks[0].u, map.trunks[0].v) : ([0, 0] as [number, number]);
    const reach = Math.max(map.w, map.h) * 0.78;

    // A spray: a card with its twig at the origin, drooping at its edges.
    const sprayGeo = new THREE.PlaneGeometry(1, 1, 3, 3);
    sprayGeo.translate(0, 0.5, 0);
    const sp = sprayGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) sp.setZ(i, -0.3 * (sp.getX(i) * sp.getX(i) + (sp.getY(i) - 0.5) * (sp.getY(i) - 0.5)));
    sprayGeo.computeVertexNormals();

    const wanted = Math.min(900, Math.round((canopy.cover * reach * reach * Math.PI) / 5.5));
    const n = fast ? Math.round(wanted * 0.5) : wanted;
    const sprayMats: THREE.Matrix4[][] = [[], []];
    const dummy = new THREE.Object3D();
    dummy.rotation.order = "YXZ";
    for (let i = 0; i < n; i++) {
      const a = rnd(i, 31) * Math.PI * 2;
      const far = Math.sqrt(rnd(i, 32));
      const x = centre[0] + Math.cos(a) * far * reach;
      const z = centre[1] + Math.sin(a) * far * reach;
      if (inClearing(map, canopy, x, z)) continue;
      // A dome: highest over the trunk, lower toward its edge, in a few loose layers.
      const y = canopy.h + 4.5 * (1 - far) + (rnd(i, 33) - 0.5) * 3.4 + (i % 3) * 1.1;
      dummy.position.set(x, y, z);
      dummy.rotation.set(-Math.PI / 2 + (rnd(i, 34) - 0.5) * 1.0, rnd(i, 35) * Math.PI * 2, (rnd(i, 36) - 0.5) * 0.8);
      const s = 2.2 + rnd(i, 37) * 2.4;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      sprayMats[i % 2].push(dummy.matrix.clone());
    }

    // Where a bough that carries a floor comes to its end, it is in leaf.
    const trunk = map.hollow?.thick ? wallPlan(map) : null;
    if (trunk) {
      (map.decks ?? []).forEach((d, di) => {
        if (!d.grown || d.h <= 1) return;
        const [cx, cz] = outlineCentre(map, d.pts);
        const far = outlineRadius(map, d.pts);
        const { ux, uz } = boughHeading(map, d, trunk, far);
        for (let k = 0; k < 9; k++) {
          const s = 1.5 + rnd(di * 11 + k, 61) * 1.3;
          dummy.position.set(cx + ux * (far + 1.05) + (rnd(di * 11 + k, 62) - 0.5) * 1.5, d.h + 1.2 + rnd(di * 11 + k, 63) * 1.2, cz + uz * (far + 1.05) + (rnd(di * 11 + k, 64) - 0.5) * 1.5);
          dummy.rotation.set(-Math.PI / 2 + (rnd(di * 11 + k, 65) - 0.5) * 1.9, rnd(di * 11 + k, 66) * Math.PI * 2, (rnd(di * 11 + k, 67) - 0.5) * 0.9);
          dummy.scale.set(s, s, s);
          dummy.updateMatrix();
          sprayMats[k % 2].push(dummy.matrix.clone());
        }
      });
    }

    // Each standing tree is in leaf: sprays round its trunk from its lowest bough up.
    (map.trees ?? []).forEach((t, ti) => {
      const [tx, tz] = toWorld(map, t.u, t.v);
      const foot = landAt(map, t.u, t.v);
      // Many small sprays, not a few great ones: a leaf the length of a man is not a leaf.
      for (let k = 0; k < (fast ? 14 : 40); k++) {
        const id = ti * 41 + k;
        const a = rnd(id, 71) * Math.PI * 2;
        const up = 0.34 + 0.6 * rnd(id, 74);
        // The crown is widest a little over half its height and draws in above and below.
        const wide = 0.5 + (2.2 + t.r * 3) * Math.sin(Math.PI * Math.min(1, (up - 0.3) / 0.68));
        const out = 0.3 + rnd(id, 72) * wide;
        const s = 1.1 + rnd(id, 73) * 1.3;
        dummy.position.set(tx + Math.cos(a) * out, foot + t.h * up, tz + Math.sin(a) * out);
        dummy.rotation.set(-Math.PI / 2 + (rnd(id, 75) - 0.5) * 1.6, rnd(id, 76) * Math.PI * 2, (rnd(id, 77) - 0.5) * 0.9);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        sprayMats[k % 2].push(dummy.matrix.clone());
      }
    });

    // A strand: a long card hung by its top, in two crossed leaves.
    const strandGeo = new THREE.PlaneGeometry(1, 1, 1, 10);
    strandGeo.translate(0, -0.5, 0);
    const strandMats: THREE.Matrix4[][] = [[], []];
    const strands_n = fast ? Math.round(canopy.strands * 0.5) : canopy.strands;
    for (let i = 0; i < strands_n; i++) {
      // Most hang in a ragged ring round the edge of the place; the rest wherever there is room.
      const ring = rnd(i, 41) < 0.7;
      const a = rnd(i, 42) * Math.PI * 2;
      const far = ring ? 0.46 + rnd(i, 43) * 0.2 : Math.sqrt(rnd(i, 43)) * 0.44;
      const x = Math.cos(a) * far * map.w * (ring ? 1.08 : 1);
      const z = Math.sin(a) * far * map.h * (ring ? 1.08 : 1);
      const u = x / map.w + 0.5;
      const v = z / map.h + 0.5;
      if (inClearing(map, canopy, x, z)) continue;
      if ((map.decks ?? []).some((d) => insideOutline(d.pts, u, v))) continue;
      const len = canopy.strandLen * (0.55 + 0.9 * rnd(i, 44)) * (ring ? 1.25 : 0.8);
      const wide = 0.9 + 0.7 * rnd(i, 45);
      const top = canopy.h + 1.5 + rnd(i, 46) * 2;
      const yaw = rnd(i, 47) * Math.PI;
      for (let leaf = 0; leaf < 2; leaf++) {
        dummy.position.set(x, top, z);
        dummy.rotation.set(0, yaw + (leaf * Math.PI) / 2, 0);
        dummy.scale.set(wide, len, wide);
        dummy.updateMatrix();
        strandMats[i % 2].push(dummy.matrix.clone());
      }
    }

    if (canopy.curtain > 0) {
      // One hanging wall round the whole place, tier under tier from the leaves toward the
      // ground: under a great weeping tree you stand inside it, and the world is beyond the fronds.
      // Inside a great tree that fills the map they hang down its wall instead.
      const wall = map.hollow && !map.hollow.at ? wallPlan(map) : null;
      const rx = wall ? wall.a : map.w * 0.5 + 1.4;
      const rz = wall ? wall.b : map.h * 0.5 + 1.4;
      const round = Math.PI * (3 * (rx + rz) - Math.sqrt((3 * rx + rz) * (rx + 3 * rz)));
      const top = canopy.h + 2;
      const foot = top - top * canopy.curtain;
      const tier = canopy.strandLen * 0.72;
      const tiers = Math.max(1, Math.ceil((top - foot) / tier));
      const per = Math.round(round * (fast ? 0.8 : 1.5));
      for (let t = 0; t < tiers; t++) {
        for (let j = 0; j < per; j++) {
          const i = 5000 + t * per + j;
          const a = ((j + rnd(i, 71)) / per) * Math.PI * 2;
          const push = (rnd(i, 72) - 0.5) * 2.6 + t * 0.3;
          let x = Math.cos(a) * (rx + push);
          let z = Math.sin(a) * (rz + push);
          if (wall) {
            const [wx, wz] = wallPoint(wall, a);
            const d = Math.hypot(wx - wall.ox, wz - wall.oz) || 1;
            const inn = 1.5 + rnd(i, 72) * 1.6 + (top - t * tier) * 0.055;
            x = wx - ((wx - wall.ox) / d) * inn;
            z = wz - ((wz - wall.oz) / d) * inn;
          }
          const y = top - t * tier - rnd(i, 73) * 1.4;
          const len = Math.min(canopy.strandLen * (0.85 + 0.5 * rnd(i, 74)), y - foot + 0.6);
          if (len < 1) continue;
          const wide = 1.0 + 0.8 * rnd(i, 75);
          const yaw = rnd(i, 76) * Math.PI;
          for (let leaf = 0; leaf < 2; leaf++) {
            dummy.position.set(x, y, z);
            dummy.rotation.set(0, yaw + (leaf * Math.PI) / 2, 0);
            dummy.scale.set(wide, len, wide);
            dummy.updateMatrix();
            strandMats[i % 2].push(dummy.matrix.clone());
          }
        }
      }
    }

    // A woven wall is half leaf: fronds hang in the gaps between its stems.
    const woven = map.hollow && map.hollow.weave > 0 ? wallPlan(map) : null;
    if (woven && map.hollow) {
      const hang = Math.round(24 + 30 * map.hollow.weave);
      for (let j = 0; j < hang; j++) {
        const i = 9000 + j;
        const [wx, wz] = wallPoint(woven, ((j + rnd(i, 81)) / hang) * Math.PI * 2);
        const top = map.hollow.up + map.hollow.h + 0.3 - rnd(i, 82) * 0.9;
        const len = map.hollow.h * (0.3 + 0.4 * rnd(i, 83));
        const wide = 0.9 + 0.7 * rnd(i, 84);
        const yaw = rnd(i, 85) * Math.PI;
        for (let leaf = 0; leaf < 2; leaf++) {
          dummy.position.set(wx, top, wz);
          dummy.rotation.set(0, yaw + (leaf * Math.PI) / 2, 0);
          dummy.scale.set(wide, len, wide);
          dummy.updateMatrix();
          strandMats[i % 2].push(dummy.matrix.clone());
        }
      }
    }

    const meshes: THREE.InstancedMesh[] = [];
    const mats: THREE.Material[] = [];
    sprays.forEach((tex, k) => {
      const mat = leafMaterial(tex, tint, "top", 0.035, 1.3);
      const depth = leafShadow("top", 0.035, 1.3);
      mats.push(mat, depth);
      meshes.push(instanced(sprayGeo, mat, depth, sprayMats[k], true));
    });
    strands.forEach((tex, k) => {
      const mat = leafMaterial(tex, tint, "hang", 0.55, 0.8);
      const depth = leafShadow("hang", 0.55, 0.8);
      mats.push(mat, depth);
      meshes.push(instanced(strandGeo, mat, depth, strandMats[k], !fast));
    });
    return { meshes, mats, textures: [...sprays, ...strands], geos: [sprayGeo, strandGeo] };
  }, [map, canopy, sheet, tint, fast]);
  useEffect(
    () => () => {
      built.mats.forEach((m) => m.dispose());
      built.textures.forEach((t) => t.dispose());
      built.geos.forEach((g) => g.dispose());
    },
    [built],
  );
  return (
    <>
      {built.meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}

/** Shafts of light where the leaves let it through: each a pair of crossed, glowing cards along the sun. */
function Shafts({ map, canopy }: { map: MapDef; canopy: Canopy }) {
  const built = useMemo(() => {
    const tex = shaftTexture();
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: map.sun ?? "#ffe7b8",
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });
    const sun = sunFrom(map);
    const up = new THREE.Vector3(0, 1, 0);
    const lean = new THREE.Quaternion().setFromUnitVectors(up, sun);
    const length = (canopy.h + 3) / Math.max(0.2, sun.y);
    const geo = new THREE.PlaneGeometry(1, 1);
    const mats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const turn = new THREE.Quaternion();
    const roofed = map.hollow?.roof ? wallPlan(map) : null;
    for (let i = 0; i < canopy.shafts; i++) {
      const x = (rnd(i, 51) - 0.5) * map.w * 0.9;
      const z = (rnd(i, 52) - 0.5) * map.h * 0.9;
      // None comes down through a roof.
      if (roofed && insideWall(roofed, x, z, 2.5)) continue;
      if ((map.trunks ?? []).some((t) => Math.hypot(x - toWorld(map, t.u, t.v)[0], z - toWorld(map, t.u, t.v)[1]) < t.r * 2.2)) continue;
      const wide = 1.3 + rnd(i, 53) * 2.4;
      for (let leaf = 0; leaf < 2; leaf++) {
        turn.setFromAxisAngle(up, rnd(i, 54) * Math.PI + (leaf * Math.PI) / 2);
        dummy.quaternion.copy(lean).multiply(turn);
        dummy.position.set(x, 0, z).addScaledVector(sun, length / 2);
        dummy.scale.set(wide, length, 1);
        dummy.updateMatrix();
        mats.push(dummy.matrix.clone());
      }
    }
    const mesh = instanced(geo, mat, null, mats, false);
    mesh.renderOrder = 6;
    return { mesh, mat, tex, geo };
  }, [map, canopy]);
  useEffect(
    () => () => {
      built.mat.dispose();
      built.tex.dispose();
      built.geo.dispose();
    },
    [built],
  );
  // The shafts breathe a little, and go out with the day.
  const shown = useRef<THREE.InstancedMesh>(null);
  useFrame(({ clock }) => {
    const mat = shown.current?.material as THREE.MeshBasicMaterial | undefined;
    if (mat) mat.opacity = (0.07 + 0.025 * Math.sin(clock.elapsedTime * 0.35)) * Math.max(0, grove.day.value - 0.25) * 1.33;
  });
  return <primitive ref={shown} object={built.mesh} />;
}

/** Leaves coming down, slowly, turning as they come. Each one wraps back to the top when it lands. */
function Falling({ map, canopy, sheet }: { map: MapDef; canopy: Canopy; sheet: THREE.Texture }) {
  const built = useMemo(() => {
    const tex = singleLeafTexture(sheet.image as HTMLImageElement);
    const top = canopy.h + 2;
    const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.8, color: canopy.leaf ?? "#c4cf8c" });
    translucent(mat, 0.4);
    twins.fall?.(mat, top);
    patch(mat, `fall:${top.toFixed(2)}`, (shader) => {
      shader.uniforms.uTime = grove.time;
      shader.vertexShader = shader.vertexShader.replace("void main() {", "uniform float uTime;\nvoid main() {").replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        #ifdef USE_INSTANCING
        {
          vec3 fallAt = vec3(instanceMatrix[3].x, instanceMatrix[3].y, instanceMatrix[3].z);
          float fallSeed = fract(sin(dot(fallAt.xz, vec2(12.9898, 78.233))) * 43758.5453);
          float fallT = uTime * (0.55 + fallSeed * 0.5) + fallSeed * 97.0;
          float fallen = mod(fallT * 0.55, ${top.toFixed(2)});
          float a1 = fallT * 1.9 + fallSeed * 6.28;
          float a2 = fallT * 1.3;
          vec3 p = transformed;
          p = vec3(p.x, p.y * cos(a1) - p.z * sin(a1), p.y * sin(a1) + p.z * cos(a1));
          p = vec3(p.x * cos(a2) + p.z * sin(a2), p.y, -p.x * sin(a2) + p.z * cos(a2));
          p.y -= fallen;
          p.x += sin(fallT * 0.9 + fallSeed * 20.0) * 0.7;
          p.z += cos(fallT * 0.7 + fallSeed * 31.0) * 0.6;
          transformed = p;
        }
        #endif`,
      );
    });
    const geo = new THREE.PlaneGeometry(0.13, 0.26);
    const mats: THREE.Matrix4[] = [];
    for (let i = 0; i < canopy.falling; i++) {
      mats.push(new THREE.Matrix4().makeTranslation((rnd(i, 61) - 0.5) * map.w * 1.1, top, (rnd(i, 62) - 0.5) * map.h * 1.1));
    }
    return { mesh: instanced(geo, mat, null, mats, false), mat, tex, geo };
  }, [map, canopy, sheet]);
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

export function CanopyLeaves({ map, canopy }: { map: MapDef; canopy: Canopy }) {
  const sheet = useTexture(SHEET);
  const { fast } = useQuality();
  return (
    <>
      <Leaves map={map} canopy={canopy} sheet={sheet} />
      {canopy.shafts > 0 && !fast && <Shafts map={map} canopy={canopy} />}
      {canopy.falling > 0 && <Falling map={map} canopy={canopy} sheet={sheet} />}
    </>
  );
}
