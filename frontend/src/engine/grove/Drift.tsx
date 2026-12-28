import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { MapDef } from "../maps";
import { insideWall, landAt, wallPlan } from "../maps";
import { useQuality } from "../quality";
import { grove, rnd, twins } from "./shader";

/**
 * What hangs in the air of a place with daylight (Plan 164).
 *
 * By day it is pollen: small pale motes that wander and catch the light. As
 * the light goes, one in three of the same points comes alight as a firefly,
 * green-gold or gold or blue or rose, and the pollen is no longer seen. Under a roof it is
 * always the hour of lamps, so the ones indoors glow at any hour.
 *
 * One draw call, and every point is moved by the graphics card: nothing is
 * worked out here each frame but the clock and the size of a pixel.
 */
const VERT = /* glsl */ `
uniform float uTime;
uniform float uDay;
uniform float uPx;
attribute vec4 aSeed;
attribute float aIn;
varying vec3 vCol;
void main() {
  float t = uTime * (0.16 + 0.3 * aSeed.y) + aSeed.x * 61.0;
  vec3 p = position;
  p.x += sin(t * 0.71 + aSeed.x * 13.0) * 0.7 + sin(t * 0.23 + aSeed.y * 9.0) * 0.5;
  p.z += cos(t * 0.63 + aSeed.x * 7.0) * 0.7 + cos(t * 0.19 + aSeed.z * 5.0) * 0.5;
  p.y += sin(t * 0.9 + aSeed.x * 5.0) * 0.22;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float night = max(1.0 - uDay, aIn * 0.7);
  float fly = step(0.66, aSeed.w);
  float blink = smoothstep(0.3, 0.75, 0.5 + 0.5 * sin(t * 2.3 + aSeed.x * 31.0));
  vec3 flyCol = aSeed.z < 0.35 ? vec3(0.78, 1.0, 0.42) : (aSeed.z < 0.65 ? vec3(1.0, 0.9, 0.42) : (aSeed.z < 0.85 ? vec3(0.45, 0.92, 1.0) : vec3(1.0, 0.58, 0.78)));
  float pollen = 0.5 * (1.0 - night) * (1.0 - aIn) * (0.6 + 0.4 * blink);
  float alight = fly * smoothstep(0.25, 0.7, night) * (0.2 + 0.8 * blink);
  vCol = vec3(1.0, 0.93, 0.68) * pollen + flyCol * 2.4 * alight;
  float size = mix(0.045 + 0.03 * aSeed.z, 0.1 + 0.07 * aSeed.y, step(0.001, alight));
  gl_PointSize = max(1.5, size * uPx / max(0.1, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */ `
varying vec3 vCol;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.0, r);
  // Its own alpha as well as its colour: the passes that set see-through things apart read it.
  if (a < 0.02) discard;
  gl_FragColor = vec4(vCol, a * a);
}`;

/** How far past the picture the air is still filled. */
const MARGIN = 6;

export function Drift({ map }: { map: MapDef }) {
  const { fast } = useQuality();
  const built = useMemo(() => {
    const count = Math.min(fast ? 240 : 900, Math.round((map.w + MARGIN * 2) * (map.h + MARGIN * 2) * 0.42));
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count * 4);
    const indoors = new Float32Array(count);
    const wall = map.hollow?.roof ? wallPlan(map) : null;
    for (let i = 0; i < count; i++) {
      const x = (rnd(i, 201) - 0.5) * (map.w + MARGIN * 2);
      const z = (rnd(i, 202) - 0.5) * (map.h + MARGIN * 2);
      const high = rnd(i, 203);
      const inside = !!wall && !!map.hollow && insideWall(wall, x, z, -0.4);
      // Thick near the ground, thin overhead; in a room, between the floor and the lamps.
      const y = inside ? (map.hollow?.up ?? 0) + 0.3 + high * Math.min(3, (map.hollow?.h ?? 3) - 0.6) : landAt(map, x / map.w + 0.5, z / map.h + 0.5) + 0.25 + high * high * 3.4;
      pos.set([x, y, z], i * 3);
      seed.set([rnd(i, 204), rnd(i, 205), rnd(i, 206), rnd(i, 207)], i * 4);
      indoors[i] = inside ? 1 : 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
    geo.setAttribute("aIn", new THREE.BufferAttribute(indoors, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uTime: grove.time, uDay: grove.day, uPx: { value: 800 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 6;
    return { points, geo, mat };
  }, [map, fast]);
  useEffect(
    () => () => {
      built.geo.dispose();
      built.mat.dispose();
    },
    [built],
  );
  const drawn = useRef<THREE.Points>(null);
  useFrame(({ camera }) => {
    const points = drawn.current;
    if (!points) return;
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 45;
    (points.material as THREE.ShaderMaterial).uniforms.uPx.value = grove.res.value.y / (2 * Math.tan((fov * Math.PI) / 360));
    points.visible = !grove.outline.value;
  });
  // The WebGPU renderer takes no shader text: there the air is simply clear.
  if (twins.on) return null;
  return <primitive ref={drawn} object={built.points} />;
}
