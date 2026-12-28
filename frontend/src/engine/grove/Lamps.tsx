import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { Component, type ReactNode, type RefObject, Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { modelUrl } from "../assets";
import type { Lamp, MapDef } from "../maps";
import { groundAt, toWorld } from "../maps";
import { usePbr } from "../materials";
import { insideWall, limbGeometry, mergeGeometries, outlineCentre, wallPlan, wallToward } from "./geom";
import { useQuality } from "../quality";
import { BEATS, CATCH, ringRound, sinceLit } from "./kindle";
import { glowTexture } from "./leafArt";
import { grove, seeThrough } from "./shader";
import { silverLantern } from "./silver";

/**
 * Lanterns (Plan 149): small warm lights that never cast a shadow. By day they
 * are a glint; as the DM's darkness comes up they are what the place is lit by.
 *
 * Two kinds are more than that (Plan 160). A great lamp under a roof also
 * lights the floor through a second, shadow-casting light, so its own frame
 * and whatever stands round it throw long shadows. And a lamp the scene marks
 * unlit is dark until the DM lights it, in colours chosen at that moment.
 *
 * Each is a photoscanned wooden lantern (Poly Haven, CC0) hung from a crooked
 * pole, a point light, and a soft halo. If the lantern's model will not load
 * the light and the halo are still there. Under a roof there are no poles: a
 * lamp near the wall hangs from a bracket grown out of it, and one out in the
 * room from a chain.
 */
const METRE = 1 / 1.524;
const WARM = "#ffb463";
/**
 * Glass for a lamp the scene gives no colour of its own (Plan 164). Mostly warm, so a place still
 * reads as lamplit, with a cool pane here and there. The light it throws is halfway back to plain
 * lamplight: the glass is what is coloured, the room is only touched by it.
 */
const GLASS = ["#ffb463", "#ff7f8e", "#ffd45e", "#5fd6e8", "#ffa24a", "#ff9ec4"];
/** How large a lamp has to be before what stands round it throws a shadow. */
const GREAT = 1.5;
/** How much of a great lamp's light falls on the floor under it, against what goes everywhere. */
const FLOOR = 2;

/** What a lamp is burning with this frame: its colours, how much of the second, and how far it has caught. */
interface Burn {
  a: THREE.Color;
  b: THREE.Color;
  two: number;
  on: number;
  bright: number;
}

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
function Motes({ burning, reach }: { burning: RefObject<Burn | null>; reach: number }) {
  const COUNT = 42;
  const lit = useRef<THREE.Points>(null);
  const unlit = useRef<THREE.Points>(null);
  const tex = useMemo(() => glowTexture(), []);
  const geos = useMemo(() => [0, 1].map(() => new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3))), []);
  useEffect(
    () => () => {
      tex.dispose();
      geos.forEach((g) => g.dispose());
    },
    [tex, geos],
  );
  useFrame(({ clock }) => {
    const burn = burning.current;
    if (!burn) return;
    // Only a lamp burning with two colours has them, and they come up with it.
    const much = burn.on * burn.two;
    [lit.current, unlit.current].forEach((pts, set) => {
      if (!pts) return;
      pts.visible = much > 0.02;
      const mat = pts.material as THREE.PointsMaterial;
      if (set) mat.color.copy(burn.b).multiplyScalar(0.16);
      else mat.color.copy(burn.a);
      mat.opacity = (set ? 0.85 : 1) * much;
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
        <pointsMaterial map={tex} size={0.16} sizeAttenuation transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
      </points>
      <points ref={unlit} geometry={geos[1]} frustumCulled={false} renderOrder={7}>
        <pointsMaterial map={tex} size={0.3} sizeAttenuation transparent opacity={0.85} depthWrite={false} fog={false} />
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

/** How tall the silver make stands, as a share of the lamp's size; its light burns in the middle of the open cage. */
const SILVER = 0.5;

/**
 * The silver make (Plan 162): no scan, no glass, nothing round it. Its carved
 * panels read as cut metal until the table fills one in, and then that one is
 * flat black: no glow, nothing moving.
 */
function SilverBody({ size, marks }: { size: number; marks: number }) {
  const made = useMemo(() => silverLantern(marks), [marks]);
  const filled = useRef<THREE.Mesh>(null);
  const open = useRef<THREE.Mesh>(null);
  const cutMat = useMemo(() => new THREE.MeshStandardMaterial({ color: "#2c2f34", metalness: 0.4, roughness: 0.8 }), []);
  const fillMat = useMemo(() => new THREE.MeshBasicMaterial({ color: "#000000", toneMapped: false, fog: false }), []);
  useEffect(
    () => () => {
      made.body.dispose();
      made.figures.forEach((g) => g.dispose());
      made.full?.dispose();
    },
    [made],
  );
  useEffect(
    () => () => {
      cutMat.dispose();
      fillMat.dispose();
    },
    [cutMat, fillMat],
  );
  useFrame(() => {
    if (filled.current) filled.current.visible = grove.mark.value;
    if (open.current) open.current.visible = !grove.mark.value;
  });
  return (
    <group scale={SILVER * size} position={[0, -0.62 * size, 0]}>
      <mesh geometry={made.body} castShadow receiveShadow>
        <meshStandardMaterial vertexColors metalness={0.92} roughness={0.3} envMapIntensity={1.4} />
      </mesh>
      {made.figures.map((g, i) => (
        <mesh key={i} ref={i === 0 ? open : undefined} geometry={g} material={cutMat} />
      ))}
      {made.full && <mesh ref={filled} geometry={made.full} material={fillMat} visible={false} />}
    </group>
  );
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
  // A plain lamp takes its glass from the set, by its place in the list; one the scene colours, leaves unlit or makes of silver is as written.
  const pane = useMemo(() => (lamp.colour || lamp.unlit || lamp.make === "silver" ? null : new THREE.Color(GLASS[index % GLASS.length])), [lamp.colour, lamp.unlit, lamp.make, index]);
  const colour = useMemo(() => lamp.colour ?? (pane ? `#${new THREE.Color(WARM).lerp(pane, 0.5).getHexString()}` : WARM), [lamp.colour, pane]);
  const light = useRef<THREE.PointLight>(null);
  const other = useRef<THREE.PointLight>(null);
  const onFloor = useRef<THREE.SpotLight>(null);
  const aim = useMemo(() => new THREE.Object3D(), []);
  const size = lamp.scale;
  const silver = lamp.make === "silver";
  // Where it burns, against where it hangs from: the scanned lantern's flame, or the middle of the open cage.
  const heart = silver ? (-0.62 + SILVER * 0.6) * size : -0.36 * size;
  const { fast } = useQuality();
  // A great lamp under a roof is the one light of its room: what stands round it throws a shadow.
  const great = indoors && size >= GREAT && !fast;
  // A lamp left unlit has no colours of its own: it takes them from the table when the DM lights it.
  const dual = !!lamp.second || !!lamp.unlit;
  const own = useMemo(() => [new THREE.Color(colour), new THREE.Color(lamp.second ?? colour)], [colour, lamp.second]);
  const burning = useRef<Burn | null>(null);
  const halo = useRef<THREE.Sprite>(null);
  const flame = useRef<THREE.Mesh>(null);
  const glow = useMemo(() => new THREE.Color(colour).multiplyScalar(lamp.unlit ? 0 : 2.4), [colour, lamp.unlit]);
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
  const mixed = useMemo(() => new THREE.Color(), []);
  useFrame(({ clock }, delta) => {
    burning.current ??= { a: new THREE.Color(), b: new THREE.Color(), two: 0, on: 0, bright: 1 };
    const burn = burning.current;
    let waiting = false;
    let flare = 0;
    if (!lamp.unlit) {
      burn.a.copy(own[0]);
      burn.b.copy(own[1]);
      burn.two = lamp.second ? 1 : 0;
      burn.on = 1;
      burn.bright = 1;
    } else {
      const lit = grove.lit.value;
      // Plan 163 — inside a ring of stones it waits for their light to reach it, then catches with a flare.
      const ring = ringRound(x, z);
      if (ring) {
        ring.held = true;
        ring.heart.set(hangAt.x, hangAt.y + heart, hangAt.z);
      }
      const since = ring ? sinceLit(map.id, clock.elapsedTime, !!lit) : Infinity;
      waiting = !!lit && since < CATCH;
      flare = lit && since < CATCH + BEATS.flare ? 1 - (since - CATCH) / BEATS.flare : 0;
      const ease = 1 - Math.exp(-Math.min(delta, 0.1) * (flare > 0 ? 7 : 1.4));
      if (lit) {
        // From dark it catches in its new colours at once; lit already, it turns from the old to the new.
        const turn = burn.on < 0.02 ? 1 : ease;
        burn.a.lerp(mixed.set(lit.colour), turn);
        burn.b.lerp(mixed.set(lit.second ?? lit.colour), turn);
        burn.two += ((lit.second ? 1 : 0) - burn.two) * turn;
        burn.bright += ((lit.bright ?? 1) - burn.bright) * turn;
      }
      burn.on += ((lit && !waiting ? 1 : 0) - burn.on) * ease;
    }
    const t = clock.elapsedTime * 7 + seed;
    const f = 0.88 + 0.12 * (Math.sin(t) * 0.5 + Math.sin(t * 2.3) * 0.3 + Math.sin(t * 5.1) * 0.2);
    // A glint by day; the light of the place by night.
    const night = 1 - grove.day.value;
    // Indoors it is always the hour of lamps: pools of light, and the dark between them.
    const power = (indoors ? 9 + 4 * night : 2.5 + 26 * night) * f * size * burn.on * burn.bright * (1 + 1.8 * flare * flare);
    // A lamp of two colours breathes from the one to the other and back.
    const breath = dual ? 0.5 + 0.5 * Math.sin(clock.elapsedTime * 0.55 + seed) : 1;
    const a = 1 - burn.two * 0.7 * (1 - breath);
    // A scene's own second colour is written to outweigh its first; one the DM picks is its equal.
    const b = burn.two * (0.3 + 0.7 * (1 - breath)) * (lamp.unlit ? 1 : 2.2);
    if (light.current) {
      light.current.intensity = power * a;
      light.current.color.copy(burn.a);
    }
    if (other.current) {
      other.current.intensity = power * b;
      other.current.color.copy(burn.b);
    }
    if (onFloor.current) {
      // The floor's share: both colours at once, in the measure each is burning.
      onFloor.current.intensity = power * (a + b) * FLOOR;
      onFloor.current.color.copy(burn.a).multiplyScalar(a / (a + b)).add(mixed.copy(burn.b).multiplyScalar(b / (a + b)));
    }
    const seen = indoors ? 0.55 : night;
    if (halo.current) {
      halo.current.material.opacity = (0.16 + 0.5 * seen) * f * burn.on;
      halo.current.scale.setScalar((1.1 + 1.5 * seen) * size * (1 + 1.2 * flare * flare));
      halo.current.material.color.copy(burn.b).lerp(burn.a, 1 - burn.two * (1 - breath));
      if (pane) halo.current.material.color.copy(pane);
    }
    if (flame.current) {
      flame.current.visible = burn.on > 0.02;
      flame.current.scale.setScalar((0.85 + 0.25 * f) * burn.on);
      (flame.current.material as THREE.MeshBasicMaterial).color.copy(burn.a).multiplyScalar(4);
    }
    // The panes, which share this one colour: dark glass until it burns.
    glow.copy(pane ?? burn.a).multiplyScalar(2.4 * burn.on);
  });

  return (
    <group>
      {pole && (
        <mesh geometry={pole} material={holder} castShadow={!indoors} />
      )}
      <group position={hangAt}>
        {silver ? (
          <SilverBody size={size} marks={lamp.marks ?? 0} />
        ) : (
          <Optional>
            <Suspense fallback={null}>
              <LanternBody glow={glow} size={size} cut={indoors && lamp.hang ? (map.hollow?.up ?? 0) + 0.3 : undefined} />
            </Suspense>
          </Optional>
        )}
        <mesh ref={flame} position={[0, heart, 0]}>
          <sphereGeometry args={[0.045 * size, 10, 8]} />
          <meshBasicMaterial toneMapped={false} />
        </mesh>
        <sprite ref={halo} position={[0, heart, 0]} renderOrder={7}>
          <spriteMaterial map={haloTex} color={colour} transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </sprite>
        <pointLight ref={light} position={[0, heart, 0]} color={colour} intensity={3} distance={(indoors ? 8 : 11) * (0.6 + 0.4 * size)} decay={1.7} castShadow={false} />
        {great && (
          <>
            <primitive object={aim} position={[0, heart - 4, 0]} />
            <spotLight
              ref={onFloor}
              target={aim}
              position={[0, heart, 0]}
              color={colour}
              intensity={3}
              angle={1.42}
              penumbra={0.3}
              distance={16}
              decay={1.3}
              castShadow
              shadow-mapSize={[2048, 2048]}
              shadow-camera-near={0.05}
              shadow-camera-far={16}
              shadow-bias={-0.0006}
              shadow-radius={2.5}
              shadow-blurSamples={10}
            />
          </>
        )}
        {dual && (
          <>
            <pointLight ref={other} position={[0, heart + 0.16 * size, 0]} color={lamp.second ?? colour} intensity={0} distance={11 * (0.6 + 0.4 * size)} decay={1.7} castShadow={false} />
            <group position={[0, heart, 0]}>
              <Motes burning={burning} reach={1.1 * size} />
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
