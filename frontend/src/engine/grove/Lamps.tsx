import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { Component, type ReactNode, Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { modelUrl } from "../assets";
import type { Lamp, MapDef } from "../maps";
import { groundAt, toWorld } from "../maps";
import { usePbr } from "../materials";
import { insideWall, limbGeometry, mergeGeometries, outlineCentre, wallPlan, wallToward } from "./geom";
import { glowTexture } from "./leafArt";
import { grove, seeThrough } from "./shader";

/**
 * Lanterns (Plan 149): small warm lights that never cast a shadow. By day they
 * are a glint; as the DM's darkness comes up they are what the place is lit by.
 *
 * Each is a photoscanned wooden lantern (Poly Haven, CC0) hung from a crooked
 * pole, a point light, and a soft halo. If the lantern's model will not load
 * the light and the halo are still there. Under a roof there are no poles: a
 * lamp near the wall hangs from a bracket grown out of it, and one out in the
 * room from a chain.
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

/**
 * What drifts up round a lamp of two colours: bright motes of the one, and
 * dark ones of the other that put out what is behind them.
 */
function Motes({ bright, dark, reach }: { bright: string; dark: string; reach: number }) {
  const COUNT = 42;
  const lit = useRef<THREE.Points>(null);
  const unlit = useRef<THREE.Points>(null);
  const tex = useMemo(() => glowTexture(), []);
  const geos = useMemo(() => [0, 1].map(() => new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3))), []);
  const shadow = useMemo(() => new THREE.Color(dark).multiplyScalar(0.16), [dark]);
  useEffect(
    () => () => {
      tex.dispose();
      geos.forEach((g) => g.dispose());
    },
    [tex, geos],
  );
  useFrame(({ clock }) => {
    [lit.current, unlit.current].forEach((pts, set) => {
      if (!pts) return;
      const pos = pts.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < COUNT; i++) {
        const seed = i * 7.13 + set * 31.7;
        const t = (clock.elapsedTime * (0.05 + 0.05 * ((i * 37) % 10) * 0.1) + seed * 0.137) % 1;
        // The bright rise turning one way, the dark sink turning the other.
        const turn = seed + clock.elapsedTime * (set ? -0.35 : 0.3);
        const far = reach * (0.25 + 0.75 * ((i * 53) % 17) / 17) * (0.6 + 0.4 * Math.sin(t * Math.PI));
        pos.setXYZ(i, Math.cos(turn) * far, (set ? 1 - t : t) * reach * 1.8 - reach * 0.5, Math.sin(turn) * far);
      }
      pos.needsUpdate = true;
    });
  });
  return (
    <>
      <points ref={lit} geometry={geos[0]} frustumCulled={false} renderOrder={8}>
        <pointsMaterial map={tex} color={bright} size={0.16} sizeAttenuation transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
      </points>
      <points ref={unlit} geometry={geos[1]} frustumCulled={false} renderOrder={7}>
        <pointsMaterial map={tex} color={shadow} size={0.3} sizeAttenuation transparent opacity={0.85} depthWrite={false} fog={false} />
      </points>
    </>
  );
}

function LanternBody({ glow, cut, size }: { glow: THREE.Color; /** Indoors: cut away with the wall, above this height. */ cut?: number; size: number }) {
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
      m.material = cut === undefined ? mat : seeThrough(mat, { above: cut, size: 4, crisp: true });
    });
    return c;
  }, [scene, glow, cut]);
  return <primitive object={body} scale={METRE * 1.5 * size} position={[0, -0.62 * size, 0]} />;
}

function Lantern({ map, lamp, index }: { map: MapDef; lamp: Lamp; index: number }) {
  const bark = usePbr("bark", [1, 1]);
  const [x, z] = toWorld(map, lamp.u, lamp.v);
  // Under a roof a lamp is the light of the room at any hour.
  const indoors = useMemo(() => {
    const wall = map.hollow?.roof ? wallPlan(map) : null;
    return !!wall && insideWall(wall, x, z);
  }, [map, x, z]);
  const floor = groundAt(map, lamp.u, lamp.v);
  const colour = lamp.colour ?? WARM;
  const light = useRef<THREE.PointLight>(null);
  const other = useRef<THREE.PointLight>(null);
  const size = lamp.scale;
  const tints = useMemo(() => (lamp.second ? [new THREE.Color(colour), new THREE.Color(lamp.second)] : null), [colour, lamp.second]);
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
    const wall = indoors && lamp.hang ? wallPlan(map) : null;
    if (wall && map.hollow) {
      const hangAt = new THREE.Vector3(x, floor + lamp.y, z);
      const [wx, wz] = wallToward(wall, x, z);
      const gap = Math.hypot(wx - x, wz - z) || 1;
      if (gap > 2.4) {
        // Out in the room: a chain from the roof.
        const high = floor + map.hollow.h;
        const chain = new THREE.CylinderGeometry(0.014, 0.014, high - hangAt.y, 5);
        chain.translate(x, (high + hangAt.y) / 2, z);
        return { pole: chain, hangAt };
      }
      // By the wall: a bracket grown out of it, crooked over the lamp.
      const ux = (x - wx) / gap;
      const uz = (z - wz) / gap;
      const y = floor + lamp.y;
      const pts = [
        new THREE.Vector3(wx - ux * 0.5, y - 0.1, wz - uz * 0.5),
        new THREE.Vector3(wx + ux * gap * 0.45, y + 0.38, wz + uz * gap * 0.45),
        new THREE.Vector3(x - ux * 0.12, y + 0.5, z - uz * 0.12),
        new THREE.Vector3(x + ux * 0.07, y + 0.36, z + uz * 0.07),
      ];
      const wood = limbGeometry(pts, 0.13, 0.035, { radial: 7, grain: 0.8, seed: 90 + index, knots: 0.2 });
      const cord = new THREE.CylinderGeometry(0.008, 0.008, 0.36, 4);
      cord.translate(x, y + 0.18, z);
      return { pole: mergeGeometries([wood, cord]), hangAt };
    }
    const top = floor + lamp.y + 0.55;
    const arm = 0.42;
    const hangAt = new THREE.Vector3(x + towardX * arm, floor + lamp.y, z + towardZ * arm);
    if (!lamp.hang) return { pole: null, hangAt: new THREE.Vector3(x, floor + lamp.y + 0.62 * lamp.scale, z) };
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
  }, [map, lamp, index, x, z, floor, indoors]);
  useEffect(() => () => pole?.dispose(), [pole]);
  // What holds an indoor lamp is cut away with the wall it grows from.
  const holder = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughness: 1, color: "#6f6457" });
    return indoors ? seeThrough(m, { above: (map.hollow?.up ?? 0) + 0.3, size: 4, crisp: true }) : m;
  }, [bark, indoors, map]);
  useEffect(() => () => holder.dispose(), [holder]);

  const seed = x * 7.3 + z * 3.1;
  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 7 + seed;
    const f = 0.88 + 0.12 * (Math.sin(t) * 0.5 + Math.sin(t * 2.3) * 0.3 + Math.sin(t * 5.1) * 0.2);
    // A glint by day; the light of the place by night.
    const night = 1 - grove.day.value;
    // Indoors it is always the hour of lamps: pools of light, and the dark between them.
    const power = (indoors ? 9 + 4 * night : 2.5 + 26 * night) * f * size;
    // A lamp of two colours breathes from the one to the other and back.
    const breath = tints ? 0.5 + 0.5 * Math.sin(clock.elapsedTime * 0.55 + seed) : 1;
    if (light.current) light.current.intensity = power * (tints ? 0.3 + 0.7 * breath : 1);
    if (other.current) other.current.intensity = power * (0.3 + 0.7 * (1 - breath)) * 2.2;
    const seen = indoors ? 0.55 : night;
    if (halo.current) {
      halo.current.material.opacity = (0.16 + 0.5 * seen) * f;
      halo.current.scale.setScalar((1.1 + 1.5 * seen) * size);
      if (tints) halo.current.material.color.copy(tints[1]).lerp(tints[0], breath);
    }
    if (flame.current) flame.current.scale.setScalar(0.85 + 0.25 * f);
  });

  return (
    <group>
      {pole && (
        <mesh geometry={pole} material={holder} castShadow={!indoors} />
      )}
      <group position={hangAt}>
        <Optional>
          <Suspense fallback={null}>
            <LanternBody glow={glow} size={size} cut={indoors && lamp.hang ? (map.hollow?.up ?? 0) + 0.3 : undefined} />
          </Suspense>
        </Optional>
        <mesh ref={flame} position={[0, -0.36 * size, 0]}>
          <sphereGeometry args={[0.045 * size, 10, 8]} />
          <meshBasicMaterial color={new THREE.Color(colour).multiplyScalar(4)} toneMapped={false} />
        </mesh>
        <sprite ref={halo} position={[0, -0.36 * size, 0]} renderOrder={7}>
          <spriteMaterial map={haloTex} color={colour} transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </sprite>
        <pointLight ref={light} position={[0, -0.36 * size, 0]} color={colour} intensity={3} distance={(indoors ? 8 : 11) * (0.6 + 0.4 * size)} decay={1.7} castShadow={false} />
        {lamp.second && (
          <>
            <pointLight ref={other} position={[0, -0.2 * size, 0]} color={lamp.second} intensity={3} distance={11 * (0.6 + 0.4 * size)} decay={1.7} castShadow={false} />
            <group position={[0, -0.36 * size, 0]}>
              <Motes bright={colour} dark={lamp.second} reach={1.1 * size} />
            </group>
          </>
        )}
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
