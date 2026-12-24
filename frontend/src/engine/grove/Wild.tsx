import { useGLTF } from "@react-three/drei";
import { Suspense, useEffect, useMemo } from "react";
import * as THREE from "three";

import { modelUrl } from "../assets";
import type { MapDef, Rock } from "../maps";
import { landAt, toWorld } from "../maps";
import { usePbr } from "../materials";
import { at, limbGeometry, mergeGeometries } from "./geom";
import { Optional } from "./Lamps";
import { moss, patch, rnd } from "./shader";

/**
 * What stands in open country (Plan 152): the boulders and stones the map
 * places, and its rough fences. The stones are photoscans (Poly Haven, CC0),
 * each sized to the width the map gives it and bedded a little into the
 * ground; a fence is a post at each point, lashed to the next with two
 * crossed poles.
 */
const UP = new THREE.Vector3(0, 1, 0);
/** At or past this half-width a rock is a boulder, and is cut from the boulder scan. */
const BOULDER = 0.9;

/** The scan's own stone with most of its colour taken out, and moss where it faces the sky: grey fieldstone, whatever was scanned. */
function weathered(src: THREE.Material): THREE.Material {
  const m = (src as THREE.MeshStandardMaterial).clone();
  patch(m, "fieldstone", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <map_fragment>",
      "#include <map_fragment>\n  diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1))), diffuseColor.rgb, 0.22) * vec3(1.02, 1.04, 1.1);",
    );
  });
  return moss(m, 0.34, "#4a5a22");
}

/** One photoscanned set, its pieces shared out among the rocks and each sized to its rock. */
function Stones({ map, model, rocks }: { map: MapDef; model: string; rocks: Rock[] }) {
  const { scene } = useGLTF(modelUrl(model));
  const built = useMemo(() => {
    const kinds: THREE.Mesh[] = [];
    scene.updateMatrixWorld(true);
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) kinds.push(o as THREE.Mesh);
    });
    const dummy = new THREE.Object3D();
    const made: THREE.Material[] = [];
    const meshes = kinds.map((src, k) => {
      const mine = rocks.filter((_, i) => i % kinds.length === k);
      const mat = weathered(src.material as THREE.Material);
      made.push(mat);
      // The piece's own turn and scale inside its file, without where it was laid out on the sheet.
      const own = new THREE.Matrix4().extractRotation(src.matrixWorld);
      own.scale(new THREE.Vector3().setFromMatrixScale(src.matrixWorld));
      if (!src.geometry.boundingBox) src.geometry.computeBoundingBox();
      const box = src.geometry.boundingBox!.clone().applyMatrix4(own);
      const size = box.getSize(new THREE.Vector3());
      const centre = box.getCenter(new THREE.Vector3());
      const half = Math.max(size.x, size.z) / 2 || 1;
      const mesh = new THREE.InstancedMesh(src.geometry, mat, Math.max(1, mine.length));
      mesh.count = mine.length;
      mine.forEach((r, i) => {
        const s = r.r / half;
        const turn = rnd(i * 7 + k, 51) * Math.PI * 2;
        const [x, z] = toWorld(map, r.u, r.v);
        // Its middle over the spot, its foot a little under the ground.
        const off = new THREE.Vector3(-centre.x, -box.min.y - 0.14 * size.y, -centre.z).multiplyScalar(s).applyAxisAngle(UP, turn);
        dummy.position.set(x + off.x, landAt(map, r.u, r.v) + off.y, z + off.z);
        dummy.rotation.set(0, turn, 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix.clone().multiply(own));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      return mesh;
    });
    return { meshes, made };
  }, [scene, map, rocks]);
  useEffect(() => () => built.made.forEach((m) => m.dispose()), [built]);
  return (
    <>
      {built.meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}

function Fences({ map }: { map: MapDef }) {
  const bark = usePbr("bark", [1, 1]);
  const geo = useMemo(() => {
    const parts: THREE.BufferGeometry[] = [];
    (map.fences ?? []).forEach((f, n) => {
      const foot = f.pts.map(([u, v]) => at(map, u, v, landAt(map, u, v)));
      foot.forEach((p, i) => {
        const seed = 200 + n * 40 + i;
        const lean = new THREE.Vector3((rnd(seed, 61) - 0.5) * 0.14, f.h, (rnd(seed, 62) - 0.5) * 0.14);
        parts.push(limbGeometry([p.clone().setY(p.y - 0.2), p.clone().add(lean)], 0.12, 0.1, { radial: 8, grain: 0.6, seed, knots: 0.1, closed: true }));
        const next = foot[i + 1];
        if (!next) return;
        // Two poles from this post to the next, one rising and one falling, a hand apart so they cross without meeting.
        const along = next.clone().sub(p).setY(0).normalize();
        const side = new THREE.Vector3(-along.z, 0, along.x).multiplyScalar(0.07);
        for (const [from, to, way] of [
          [0.2, 0.86, 1],
          [0.86, 0.2, -1],
        ]) {
          const a = p.clone().addScaledVector(side, way).setY(p.y + f.h * from);
          const b = next.clone().addScaledVector(side, way).setY(next.y + f.h * to);
          const mid = a.clone().lerp(b, 0.5);
          mid.y -= 0.04;
          parts.push(limbGeometry([a, mid, b], 0.04, 0.032, { radial: 6, grain: 0.5, seed: seed + 7 * way, knots: 0.22, closed: true }));
        }
      });
    });
    return parts.length ? mergeGeometries(parts) : null;
  }, [map]);
  const mat = useMemo(
    () => moss(new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.roughnessMap, roughness: 1, color: "#c4b59a" }), 0.18),
    [bark],
  );
  useEffect(() => () => geo?.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);
  if (!geo) return null;
  return <mesh geometry={geo} material={mat} castShadow receiveShadow />;
}

export function Wild({ map }: { map: MapDef }) {
  const { boulders, stones } = useMemo(() => {
    const rocks = map.rocks ?? [];
    return { boulders: rocks.filter((r) => r.r >= BOULDER), stones: rocks.filter((r) => r.r < BOULDER) };
  }, [map]);
  return (
    <>
      {!!map.fences?.length && <Fences map={map} />}
      {/* Photoscans from a CDN: the place stands without them if they will not come. */}
      <Optional>
        <Suspense fallback={null}>
          {boulders.length > 0 && <Stones map={map} model="boulder_01" rocks={boulders} />}
          {stones.length > 0 && <Stones map={map} model="rock_moss_set_01" rocks={stones} />}
        </Suspense>
      </Optional>
    </>
  );
}
