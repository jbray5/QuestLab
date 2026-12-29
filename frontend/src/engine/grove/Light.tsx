import { Environment } from "@react-three/drei";
import { useMemo } from "react";
import * as THREE from "three";

import type { MapDef } from "../maps";
import { useQuality } from "../quality";
import { groveLight } from "./daylight";
import { sunFrom } from "./geom";
import { grove, twins } from "./shader";

/**
 * The light of a place under trees (Plan 149), from noon to night on the DM's
 * darkness dial.
 *
 * A dial that only dims the sun gives a grey afternoon. This one moves the day
 * on: the sun warms and sinks to an ember, then hands over to a cool moon that
 * still throws the leaves' shadow, and the lamps (which read the same clock)
 * come up as it goes. One shadow-casting light throughout.
 */
const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKY_FRAG = /* glsl */ `
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uGlow;
uniform vec3 uSun;
uniform vec2 uStars;
uniform float uTime;
varying vec3 vDir;
// Stars: the sky cut into cells, one cell in sixty holding a point that comes and goes a little.
float stars(vec3 d) {
  vec3 p = d * 70.0;
  vec3 cell = floor(p);
  float pick = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  float lit = step(0.983, pick);
  float round = smoothstep(0.3, 0.0, length(fract(p) - 0.5));
  return lit * round * (0.65 + 0.35 * sin(uTime * (1.0 + pick * 3.0) + pick * 90.0));
}
void main() {
  // Haze at the horizon (the fog's own colour, so the far wood melts into it), clearer overhead,
  // and a warm bloom round where the light comes from.
  float up = clamp(vDir.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.55));
  float toward = max(0.0, dot(normalize(vDir), uSun));
  col += uGlow * (0.35 * pow(toward, 6.0) + 0.5 * pow(toward, 48.0));
  if (uStars.x > 0.01) col += vec3(0.82, 0.9, 1.0) * stars(normalize(vDir)) * uStars.x * 1.6 * smoothstep(0.04, 0.3, vDir.y);
  gl_FragColor = vec4(col, 1.0);
}`;

/** The sky beyond the trees: a dome that keeps the horizon the colour of the haze. */
function Sky({ horizon, zenith, glow, sun, stars }: { horizon: THREE.Color; zenith: THREE.Color; glow: THREE.Color; sun: THREE.Vector3; stars: number }) {
  const uniforms = useMemo(
    () => ({ uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3() }, uStars: { value: new THREE.Vector2() }, uTime: grove.time }),
    [],
  );
  uniforms.uStars.value.set(stars, 0);
  uniforms.uHorizon.value.copy(horizon);
  uniforms.uZenith.value.copy(zenith);
  uniforms.uGlow.value.copy(glow);
  uniforms.uSun.value.copy(sun);
  // On the WebGPU renderer (Plan 151) the dome is a node material reading the same four values.
  const node = useMemo(() => twins.sky?.({ horizon: uniforms.uHorizon.value, zenith: uniforms.uZenith.value, glow: uniforms.uGlow.value, sun: uniforms.uSun.value }) ?? null, [uniforms]);
  return (
    <mesh scale={230} renderOrder={-10} frustumCulled={false}>
      <sphereGeometry args={[1, 32, 16]} />
      {node ? (
        <primitive object={node} attach="material" />
      ) : (
        <shaderMaterial vertexShader={SKY_VERT} fragmentShader={SKY_FRAG} uniforms={uniforms} side={THREE.BackSide} depthWrite={false} fog={false} toneMapped={false} />
      )}
    </mesh>
  );
}

export function GroveLight({ map, darkness, overcast }: { map: MapDef; darkness: number; overcast: boolean }) {
  const { fast } = useQuality();
  const l = useMemo(() => groveLight(map, darkness, overcast), [map, darkness, overcast]);
  const span = Math.max(map.w, map.h);
  const toSun = useMemo(() => sunFrom(map), [map]);
  const from = useMemo(() => toSun.clone().multiplyScalar(span * 2.4), [toSun, span]);
  // Wide enough that the leaves which shade the map are all inside it.
  const reach = span * 0.92;
  return (
    <>
      <color attach="background" args={[l.bg]} />
      <fogExp2 attach="fog" args={[l.bg, l.haze]} />
      <Sky horizon={l.bg} zenith={l.zenith} glow={l.glow} sun={toSun} stars={l.stars} />
      <Environment preset="forest" environmentIntensity={l.env} />
      <hemisphereLight args={[l.skyLight, l.earthLight, l.skyPower]} />
      <directionalLight
        position={from}
        intensity={l.sunPower}
        color={l.sun}
        castShadow
        shadow-mapSize={fast ? [1024, 1024] : [4096, 4096]}
        shadow-camera-left={-reach}
        shadow-camera-right={reach}
        shadow-camera-top={reach}
        shadow-camera-bottom={-reach}
        shadow-camera-near={1}
        shadow-camera-far={span * 5.5}
        shadow-bias={-0.0008}
        shadow-normalBias={0.03}
        shadow-radius={2.2}
        shadow-blurSamples={10}
      />
    </>
  );
}
