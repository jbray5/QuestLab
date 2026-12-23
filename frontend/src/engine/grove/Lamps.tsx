import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { Component, type ReactNode, Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { modelUrl } from "../assets";
import type { Lamp, MapDef } from "../maps";
import { groundAt, toWorld } from "../maps";
import { usePbr } from "../materials";
import { limbGeometry, mergeGeometries, outlineCentre } from "./geom";
import { glowTexture } from "./leafArt";
import { grove } from "./shader";

/**
 * Lanterns (Plan 149): small warm lights that never cast a shadow. By day they
 * are a glint; as the DM's darkness comes up they are what the place is lit by.
 *
 * Each is a photoscanned wooden lantern (Poly Haven, CC0) hung from a crooked
 * pole, a point light, and a soft halo. If the lantern's model will not load
 * the light and the halo are still there.
 */
const METRE = 1 / 1.524;
const WARM = "#ffb463";

/** Anything optional: if it fails to load, it is simply not there. */
export class Optional extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.warn("left out of the scene:", error.message);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function LanternBody({ glow }: { glow: THREE.Color }) {
  const { scene } = useGLTF(modelUrl("wooden_lantern_01"));
  const body = useMemo(() => {
    const c = scene.clone(true);
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      const mat = (m.material as THREE.MeshStandardMaterial).clone();
      // The panes: lit from inside.
      if (mat.transparent || /glass/i.test(mat.name)) {
        mat.transparent = true;
        mat.opacity = 0.55;
        mat.emissive = glow;
        mat.emissiveIntensity = 1;
        mat.depthWrite = false;
        m.castShadow = false;
      }
      m.material = mat;
    });
    return c;
  }, [scene, glow]);
  return <primitive object={body} scale={METRE * 1.5} position={[0, -0.62, 0]} />;
}

function Lantern({ map, lamp, index }: { map: MapDef; lamp: Lamp; index: number }) {
  const bark = usePbr("bark", [1, 1]);
  const [x, z] = toWorld(map, lamp.u, lamp.v);
  const floor = groundAt(map, lamp.u, lamp.v);
  const colour = lamp.colour ?? WARM;
  const light = useRef<THREE.PointLight>(null);
  const halo = useRef<THREE.Sprite>(null);
  const flame = useRef<THREE.Mesh>(null);
  const glow = useMemo(() => new THREE.Color(colour).multiplyScalar(2.4), [colour]);
  const haloTex = useMemo(() => glowTexture(), []);
  useEffect(() => () => haloTex.dispose(), [haloTex]);

  // The pole: up from the floor, then crooked over toward the middle of the floor it lights.
  const { pole, hangAt } = useMemo(() => {
    let towardX = Math.cos(index * 2.4);
    let towardZ = Math.sin(index * 2.4);
    let best = Infinity;
    for (const d of map.decks ?? []) {
      const [cx, cz] = outlineCentre(map, d.pts);
      const dist = Math.hypot(cx - x, cz - z);
      if (dist < best && dist > 0.2 && dist < 6) {
        best = dist;
        towardX = (cx - x) / dist;
        towardZ = (cz - z) / dist;
      }
    }
    const top = floor + lamp.y + 0.55;
    const arm = 0.42;
    const hangAt = new THREE.Vector3(x + towardX * arm, floor + lamp.y, z + towardZ * arm);
    if (!lamp.hang) return { pole: null, hangAt: new THREE.Vector3(x, floor + lamp.y + 0.62, z) };
    const pts = [
      new THREE.Vector3(x, floor - 0.1, z),
      new THREE.Vector3(x - towardX * 0.04, floor + (top - floor) * 0.55, z - towardZ * 0.04),
      new THREE.Vector3(x + towardX * 0.03, top - 0.08, z + towardZ * 0.03),
      new THREE.Vector3(x + towardX * arm * 0.6, top + 0.08, z + towardZ * arm * 0.6),
      new THREE.Vector3(x + towardX * (arm + 0.06), top - 0.02, z + towardZ * (arm + 0.06)),
    ];
    const wood = limbGeometry(pts, 0.065, 0.03, { radial: 7, grain: 0.8, seed: 90 + index, knots: 0.12 });
    const cord = new THREE.CylinderGeometry(0.008, 0.008, top - 0.05 - hangAt.y, 4);
    cord.translate(hangAt.x, (top - 0.05 + hangAt.y) / 2, hangAt.z);
    return { pole: mergeGeometries([wood, cord]), hangAt };
  }, [map, lamp, index, x, z, floor]);
  useEffect(() => () => pole?.dispose(), [pole]);

  const seed = x * 7.3 + z * 3.1;
  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 7 + seed;
    const f = 0.88 + 0.12 * (Math.sin(t) * 0.5 + Math.sin(t * 2.3) * 0.3 + Math.sin(t * 5.1) * 0.2);
    // A glint by day; the light of the place by night.
    const night = 1 - grove.day.value;
    if (light.current) light.current.intensity = (2.5 + 26 * night) * f;
    if (halo.current) {
      halo.current.material.opacity = (0.16 + 0.5 * night) * f;
      halo.current.scale.setScalar(1.1 + 1.5 * night);
    }
    if (flame.current) flame.current.scale.setScalar(0.85 + 0.25 * f);
  });

  return (
    <group>
      {pole && (
        <mesh geometry={pole} castShadow>
          <meshStandardMaterial map={bark.map} normalMap={bark.normalMap} roughness={1} color="#6f6457" />
        </mesh>
      )}
      <group position={hangAt}>
        <Optional>
          <Suspense fallback={null}>
            <LanternBody glow={glow} />
          </Suspense>
        </Optional>
        <mesh ref={flame} position={[0, -0.36, 0]}>
          <sphereGeometry args={[0.045, 10, 8]} />
          <meshBasicMaterial color={new THREE.Color(colour).multiplyScalar(4)} toneMapped={false} />
        </mesh>
        <sprite ref={halo} position={[0, -0.36, 0]} renderOrder={7}>
          <spriteMaterial map={haloTex} color={colour} transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </sprite>
        <pointLight ref={light} position={[0, -0.36, 0]} color={colour} intensity={3} distance={11} decay={1.7} castShadow={false} />
      </group>
    </group>
  );
}

export function Lamps({ map }: { map: MapDef }) {
  return (
    <>
      {(map.lamps ?? []).map((l, i) => (
        <Lantern key={i} map={map} lamp={l} index={i} />
      ))}
    </>
  );
}
