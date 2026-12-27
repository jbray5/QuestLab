import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { BEATS, CATCH, sinceLit, standRing } from "./kindle";
import { glowTexture } from "./leafArt";
import { grove, rnd } from "./shader";

/** Points along each run of light. */
const P = 30;
/** How long one stone's light takes to reach the next, in seconds. */
const LEAP = 0.34;

const smooth = (v: number) => {
  const k = Math.min(1, Math.max(0, v));
  return k * k * (3 - 2 * k);
};

/**
 * The light that runs a ring of stones when the lamp inside it is lit (Plan 163):
 * stone to stone the whole way round, then from every stone in to the lamp. It
 * is drawn only while it plays, and the one light it carries is always there at
 * nothing, so starting it never rebuilds a shader.
 */
export function Kindling({ mapId, tips, at }: { mapId: string; tips: [number, number, number][]; at: [number, number] }) {
  const n = tips.length;
  const runs = n * 2;
  const tex = useMemo(() => glowTexture(), []);
  const { beads, wire, caps } = useMemo(() => {
    const position = new THREE.BufferAttribute(new Float32Array(runs * P * 3), 3);
    const color = new THREE.BufferAttribute(new Float32Array(runs * P * 3), 3);
    const beads = new THREE.BufferGeometry().setAttribute("position", position).setAttribute("color", color);
    // The same points again, joined up: the bright thread down the middle of each run.
    const wire = new THREE.BufferGeometry().setAttribute("position", position).setAttribute("color", color);
    const joins: number[] = [];
    for (let r = 0; r < runs; r++) for (let i = 0; i < P - 1; i++) joins.push(r * P + i, r * P + i + 1);
    wire.setIndex(joins);
    const caps = new THREE.BufferGeometry()
      .setAttribute("position", new THREE.BufferAttribute(new Float32Array(tips.flat()), 3))
      .setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    return { beads, wire, caps };
  }, [tips, n, runs]);
  useEffect(
    () => () => {
      beads.dispose();
      wire.dispose();
      caps.dispose();
    },
    [beads, wire, caps],
  );
  useEffect(() => () => tex.dispose(), [tex]);

  const ring = useRef<ReturnType<typeof standRing>[0] | null>(null);
  useEffect(() => {
    const [stood, leave] = standRing(at[0], at[1]);
    ring.current = stood;
    return () => {
      ring.current = null;
      leave();
    };
  }, [at]);

  const group = useRef<THREE.Group>(null);
  const run = useRef<THREE.Points>(null);
  const tops = useRef<THREE.Points>(null);
  const light = useRef<THREE.PointLight>(null);
  const tint = useMemo(() => [new THREE.Color(), new THREE.Color(), new THREE.Color()], []);
  const from = useMemo(() => new THREE.Vector3(), []);
  const to = useMemo(() => new THREE.Vector3(), []);
  const mid = useMemo(() => tips.reduce((sum, p) => sum + p[1], 0) / Math.max(1, n), [tips, n]);

  useFrame(({ clock }) => {
    const lit = grove.lit.value;
    const t = sinceLit(mapId, clock.elapsedTime, !!lit);
    const over = CATCH + Math.max(BEATS.fade, 2.4);
    const playing = !!lit && t < over && !!ring.current?.held;
    if (group.current) group.current.visible = playing;
    if (light.current && !playing) light.current.intensity = 0;
    if (!playing || !lit || !ring.current || !run.current || !tops.current) return;

    const [first, second, blend] = tint;
    first.set(lit.colour);
    second.set(lit.second ?? lit.colour);
    // The second colour may be a dark one: every other run leans to it without going out.
    blend.copy(first).lerp(second, 0.55);
    const dying = 1 - smooth((t - CATCH) / BEATS.fade);
    const tick = Math.floor(clock.elapsedTime * 24);
    const pos = run.current.geometry.attributes.position as THREE.BufferAttribute;
    const col = run.current.geometry.attributes.color as THREE.BufferAttribute;
    const heart = ring.current.heart;
    // The round takes its whole beat: the last leap lands as the gathering starts.
    const step = (BEATS.round - LEAP) / Math.max(1, n - 1);

    for (let r = 0; r < runs; r++) {
      const inward = r >= n;
      const k = r % n;
      from.fromArray(tips[k]);
      if (inward) to.copy(heart);
      else to.fromArray(tips[(k + 1) % n]);
      // How far along this run the light has got.
      const grown = inward ? smooth((t - BEATS.round) / BEATS.gather) ** 1.6 : smooth((t - k * step) / LEAP);
      const length = from.distanceTo(to);
      const bow = inward ? 0.3 + 0.08 * length : 0.12 * length;
      const hue = k % 2 ? blend : first;
      // A run round the ring thins once the light has gone in; one going in burns to the end.
      const held = inward ? 1 : 1 - 0.55 * smooth((t - BEATS.round) / BEATS.gather);
      for (let i = 0; i < P; i++) {
        const s = i / (P - 1);
        const idx = r * P + i;
        const swell = Math.sin(s * Math.PI);
        // It never holds still: each point is somewhere new twenty-four times a second.
        const shake = 0.055 * swell;
        pos.setXYZ(
          idx,
          from.x + (to.x - from.x) * s + (rnd(tick + idx * 3, 81) - 0.5) * shake,
          from.y + (to.y - from.y) * s + swell * bow + (rnd(tick + idx * 3, 82) - 0.5) * shake,
          from.z + (to.z - from.z) * s + (rnd(tick + idx * 3, 83) - 0.5) * shake,
        );
        const reached = s <= grown ? 1 : 0;
        // Brightest where it is still running.
        const head = grown < 1 ? Math.exp(-((((grown - s) * P) / 2.2) ** 2)) : 0;
        const power = reached * dying * held * (2.1 + 1.1 * rnd(tick + idx, 84) + 6 * head);
        col.setXYZ(idx, hue.r * power, hue.g * power, hue.b * power);
      }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;

    // Each stone's tip, alight from the moment the light reaches it, and a while after the rest has gone.
    const tipCol = tops.current.geometry.attributes.color as THREE.BufferAttribute;
    const ember = 1 - smooth((t - CATCH) / (over - CATCH));
    let alight = 0;
    for (let k = 0; k < n; k++) {
      const caught = smooth((t - k * step) / 0.2);
      alight += caught;
      const power = caught * ember * (2.2 + 0.8 * rnd(tick + k, 85));
      const hue = k % 2 ? blend : first;
      tipCol.setXYZ(k, hue.r * power, hue.g * power, hue.b * power);
    }
    tipCol.needsUpdate = true;

    if (light.current) {
      // What the room sees of it: more with every stone, most as it goes in, then it is the lamp's turn.
      const gathering = smooth((t - BEATS.round) / BEATS.gather);
      light.current.color.copy(first);
      light.current.intensity = (alight / Math.max(1, n)) * (5 + 9 * gathering) * dying * (0.85 + 0.3 * rnd(tick, 86));
    }
  });

  return (
    <>
      <pointLight ref={light} position={[at[0], mid, at[1]]} intensity={0} distance={9} decay={1.6} castShadow={false} />
      <group ref={group} visible={false}>
        <points ref={run} geometry={beads} frustumCulled={false} renderOrder={9}>
          <pointsMaterial map={tex} size={0.15} sizeAttenuation vertexColors transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </points>
        <lineSegments geometry={wire} frustumCulled={false} renderOrder={9}>
          <lineBasicMaterial vertexColors transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </lineSegments>
        <points ref={tops} geometry={caps} frustumCulled={false} renderOrder={9}>
          <pointsMaterial map={tex} size={0.42} sizeAttenuation vertexColors transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
        </points>
      </group>
    </>
  );
}
