import { useTexture } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { Canopy, MapDef } from "../maps";
import { insideOutline, toWorld } from "../maps";
import { useQuality } from "../quality";
import { sunFrom } from "./geom";
import { shaftTexture, singleLeafTexture, sprayTexture, strandTexture } from "./leafArt";
import { grove, patch, rnd, seeThrough, translucent, wind } from "./shader";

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

function leafMaterial(map: THREE.Texture, tint: string, along: string, reach: number, speed: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.74, metalness: 0, color: tint });
  translucent(m, 0.42);
  wind(m, along, reach, speed);
  seeThrough(m, { near: 6 });
  return m;
}

/** The same sway for the shadow the card throws, so the light on the ground moves with the leaves. */
function leafShadow(along: string, reach: number, speed: number): THREE.MeshDepthMaterial {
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

    const meshes: THREE.InstancedMesh[] = [];
    const mats: THREE.Material[] = [];
    sprays.forEach((tex, k) => {
      const mat = leafMaterial(tex, tint, "uv.y", 0.035, 1.3);
      const depth = leafShadow("uv.y", 0.035, 1.3);
      mats.push(mat, depth);
      meshes.push(instanced(sprayGeo, mat, depth, sprayMats[k], true));
    });
    strands.forEach((tex, k) => {
      const mat = leafMaterial(tex, tint, "pow(1.0 - uv.y, 1.6)", 0.55, 0.8);
      const depth = leafShadow("pow(1.0 - uv.y, 1.6)", 0.55, 0.8);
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
    for (let i = 0; i < canopy.shafts; i++) {
      const x = (rnd(i, 51) - 0.5) * map.w * 0.9;
      const z = (rnd(i, 52) - 0.5) * map.h * 0.9;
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
