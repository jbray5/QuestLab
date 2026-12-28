import * as THREE from "three";

import type { LampLight } from "../maps";

/**
 * Shader patches shared by everything that grows (Plan 149).
 *
 * The scene's materials are three's own standard materials, so they take the
 * room's light, shadow and fog like everything else. What they need on top is
 * small: wind, a little light through a leaf, and stepping out of the way of
 * the camera. Each is a patch on the stock shader; `patch` lets several stack
 * on one material and keeps three's program cache honest about which are on.
 */
type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

/** Seconds since the scene started, and how bright the day is (1 full day, 0 night). One object, read by every patched shader. */
export const grove = {
  time: { value: 0 },
  day: { value: 1 },
  /** x, y: the inner and outer radius of the window as a fraction of the half-screen; z: view distance to what the camera looks at; w: on. */
  see: { value: new THREE.Vector4(0.72, 0.96, 10, 1) },
  res: { value: new THREE.Vector2(1, 1) },
  /** What the DM has lit this map's unlit lamps with; null while they are dark (Plan 160). */
  lit: { value: null as LampLight | null },
  /** Whether the table has filled in one carved panel of this map's lamps (Plan 162). */
  mark: { value: false },
  /** Whether the frame is being redrawn as outlines (Plan 162): what is only a glow in the air is put away while it is. */
  outline: { value: false },
};

/**
 * Each patch's twin for the WebGPU renderer (Plan 151), which ignores edited shader text and wants
 * nodes. Empty until `gpu/nodes.ts` is loaded, which only the WebGPU table does: on WebGL these stay
 * unset and cost nothing.
 */
export const twins: {
  /** Set once the twins are in: from then on a patch is its twin alone, and the shader text is left be. */
  on?: boolean;
  see?: (mat: THREE.Material, opts: SeeOptions) => void;
  moss?: (mat: THREE.Material, amount: number, tint: string) => void;
  upLit?: (mat: THREE.Material) => void;
  wind?: (mat: THREE.Material, free: Free, reach: number, speed: number) => void;
  translucent?: (mat: THREE.Material, amount: number) => void;
  shade?: (mat: THREE.Material, keep: number) => void;
  /** Leaves let most of the sun past: only `share` of a card's shadow lands. */
  thinShadow?: (mat: THREE.Material, share: number) => void;
  /** The forest floor: grass yielding to earth where the mask says. */
  ground?: (mat: THREE.MeshStandardMaterial, g: { mask: THREE.Texture; size: THREE.Vector2; soil: { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture } }) => void;
  /** A leaf falling from `top`, turning as it falls. */
  fall?: (mat: THREE.Material, top: number) => void;
  /** The two that were shader text from end to end come back as complete materials. */
  sky?: (u: { horizon: THREE.Color; zenith: THREE.Color; glow: THREE.Color; sun: THREE.Vector3 }) => THREE.Material;
  flame?: (colour: string, seed: number) => THREE.Material;
} = {};

/**
 * How free of its fixing a vertex of a wind-blown card is (0 held, 1 free): the `top` of a spray,
 * the foot of a strand that `hang`s, the tip of a grass `blade`, the head of a `stem`.
 */
export type Free = "top" | "hang" | "blade" | "stem";
const FREE: Record<Free, string> = {
  top: "uv.y",
  hang: "pow(1.0 - uv.y, 1.6)",
  blade: "uv.y * uv.y",
  stem: "clamp(position.y * 2.2, 0.0, 1.0)",
};

/** Add a patch to a material's shader. `key` names it for the program cache. */
export function patch<T extends THREE.Material>(mat: T, key: string, fn: (shader: Shader) => void): T {
  // The WebGPU renderer never runs these, and keys every material on all it carries, each frame.
  if (twins.on) return mat;
  const before = mat.onBeforeCompile;
  const beforeKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    fn(shader);
  };
  mat.customProgramCacheKey = () => `${beforeKey.call(mat)}|${key}`;
  mat.needsUpdate = true;
  return mat;
}

/** Give a patched shader the fragment's place in the world (`vGroveW`). Safe to call from several patches. */
function withWorld(shader: Shader): void {
  if (shader.vertexShader.includes("vGroveW")) return;
  shader.vertexShader = shader.vertexShader.replace("void main() {", "varying vec3 vGroveW;\nvoid main() {").replace(
    "#include <project_vertex>",
    /* glsl */ `#include <project_vertex>
    {
      vec4 groveW = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        groveW = instanceMatrix * groveW;
      #endif
      vGroveW = (modelMatrix * groveW).xyz;
    }`,
  );
  shader.fragmentShader = shader.fragmentShader.replace("void main() {", "varying vec3 vGroveW;\nvoid main() {");
}

const SEE_DECL = /* glsl */ `
uniform vec4 uSee;
uniform vec2 uSeeRes;
`;

export interface SeeOptions {
  /** Only what stands higher than this (world units) steps aside; the foot stays. */
  above?: number;
  /** Anything nearer the camera than this fades out wherever it is on screen: a leaf against the lens is not scenery. */
  near?: number;
  /** Shrink (or grow) the window: 1 is the shared size. */
  size?: number;
  /** Cut cleanly instead of fading: a wall opened like a model's, not a haze of dots. */
  crisp?: boolean;
}

/**
 * Let the camera see through this material when it is in the way.
 * Only for lit materials (they carry the view position the test needs).
 */
export function seeThrough<T extends THREE.Material>(mat: T, opts: SeeOptions = {}): T {
  const above = opts.above;
  const near = opts.near ?? 0;
  const size = opts.size ?? 1;
  const crisp = !!opts.crisp;
  twins.see?.(mat, opts);
  return patch(mat, `see:${above ?? "-"}:${near}:${size}:${crisp}`, (shader) => {
    shader.uniforms.uSee = grove.see;
    shader.uniforms.uSeeRes = grove.res;
    if (above !== undefined) withWorld(shader);
    const main = /* glsl */ `
{
  // Whatever stands between the camera and what it is looking at steps aside:
  // a soft-edged window through it, dithered, so the table is never hidden
  // behind its own scenery. The frame's edges keep theirs.
  vec2 seeP = (gl_FragCoord.xy / uSeeRes) * 2.0 - 1.0;
  float seeNear = smoothstep(uSee.z - ${crisp ? "1.4" : "0.6"}, uSee.z - ${crisp ? "1.8" : "2.6"}, vViewPosition.z);
  float seeOpen = (1.0 - smoothstep(uSee.x * ${size.toFixed(3)}, uSee.y * ${size.toFixed(3)}, length(seeP))) * seeNear * uSee.w;
  ${above !== undefined ? `seeOpen *= smoothstep(${above.toFixed(3)}, ${(above + (crisp ? 0.3 : 2.5)).toFixed(3)}, vGroveW.y);` : ""}
  ${near > 0 ? `seeOpen = max(seeOpen, 1.0 - smoothstep(${(near * 0.45).toFixed(3)}, ${near.toFixed(3)}, vViewPosition.z));` : ""}
  ${crisp ? "if (seeOpen > 0.5) discard;" : "float seeDither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\n  if (seeOpen > seeDither) discard;"}
}
`;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", `${SEE_DECL}\nvoid main() {`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${main}`);
  });
}

/**
 * Moss: whatever faces the sky goes green, in patches, the way old wood does
 * in a damp wood. `amount` is how much of an upward face it takes.
 */
export function moss<T extends THREE.Material>(mat: T, amount = 0.7, tint = "#3d5216"): T {
  const c = new THREE.Color(tint);
  twins.moss?.(mat, amount, tint);
  return patch(mat, `moss:${amount}:${tint}`, (shader) => {
    withWorld(shader);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      /* glsl */ `#include <normal_fragment_maps>
      {
        vec3 mossUp = inverseTransformDirection(normal, viewMatrix);
        vec2 mossP = vGroveW.xz * 0.9;
        float mossN = 0.5 + 0.25 * sin(mossP.x * 1.7 + sin(mossP.y * 2.3)) + 0.25 * sin(mossP.y * 3.1 + sin(mossP.x * 1.3) * 2.0);
        float mossLum = dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1));
        float mossK = smoothstep(0.3, 0.8, mossUp.y + (mossN - 0.5) * 0.7 + (mossLum - 0.25) * 0.8) * ${amount.toFixed(3)};
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)}) * (0.45 + mossLum * 2.4), mossK);
        roughnessFactor = mix(roughnessFactor, 1.0, mossK);
      }`,
    );
  });
}

/**
 * A card that stands up but is lit as the ground under it is: grass. Both of
 * its faces take the light from above, so a tuft is never half dark.
 */
export function upLit<T extends THREE.Material>(mat: T): T {
  twins.upLit?.(mat);
  return patch(mat, "uplit", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\n  normal = normalize(vNormal);");
  });
}

/**
 * Wind on an instanced card: each instance sways on its own beat, more at the
 * free end. `free` says how free a vertex is.
 */
export function wind<T extends THREE.Material>(mat: T, free: Free, reach: number, speed = 1): T {
  const along = FREE[free];
  twins.wind?.(mat, free, reach, speed);
  return patch(mat, `wind:${along}:${reach}:${speed}`, (shader) => {
    shader.uniforms.uTime = grove.time;
    shader.vertexShader = shader.vertexShader
      .replace("void main() {", "uniform float uTime;\nvoid main() {")
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
            vec3 windAt = vec3(instanceMatrix[3].x, instanceMatrix[3].y, instanceMatrix[3].z);
          #else
            vec3 windAt = vec3(modelMatrix[3].x, modelMatrix[3].y, modelMatrix[3].z);
          #endif
          float windBeat = windAt.x * 0.37 + windAt.z * 0.29 + windAt.y * 0.11;
          float windFree = ${along};
          float windT = uTime * ${speed.toFixed(3)};
          // A slow gust that crosses the whole place, and a quicker flutter of its own.
          float gust = 0.6 + 0.4 * sin(windT * 0.31 + windAt.x * 0.08 + windAt.z * 0.05);
          transformed.x += (sin(windT * 0.9 + windBeat) + 0.35 * sin(windT * 2.3 + windBeat * 1.7)) * ${reach.toFixed(3)} * windFree * gust;
          transformed.z += (cos(windT * 0.7 + windBeat * 1.3) + 0.3 * sin(windT * 2.9 + windBeat)) * ${(reach * 0.7).toFixed(3)} * windFree * gust;
        }`,
      );
  });
}

/**
 * Light through a leaf: the side away from the sun is not black, it glows
 * green. A cheap stand-in for translucency — the leaf's own colour, added
 * back in by day and gone by night.
 */
export function translucent<T extends THREE.Material>(mat: T, amount = 0.32): T {
  twins.translucent?.(mat, amount);
  return patch(mat, `leaf:${amount}`, (shader) => {
    shader.uniforms.uDay = grove.day;
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform float uDay;\nvoid main() {")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * ${amount.toFixed(3)} * uDay;`);
  });
}

/**
 * Indoors: only `keep` of the sky's light reaches this. What is left to see it
 * by is the room's own lamps.
 */
export function shade<T extends THREE.Material>(mat: T, keep = 0.3): T {
  twins.shade?.(mat, keep);
  return patch(mat, `shade:${keep}`, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <lights_fragment_end>",
      `#include <lights_fragment_end>\n  reflectedLight.indirectDiffuse *= ${keep.toFixed(3)};\n  reflectedLight.indirectSpecular *= ${keep.toFixed(3)};`,
    );
  });
}

/** A deterministic scatter in [0, 1): the same index and salt always give the same number. */
export function rnd(i: number, salt: number): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * `noise2` for one seed, for a caller that asks a whole texture's worth: the same numbers, with
 * each corner of the lattice worked out once instead of once per pixel that touches it.
 * `reachX` and `reachZ` are how far from zero it will be asked; beyond that it still answers,
 * at the old cost.
 */
export function noiseOver(seed: number, reachX: number, reachZ: number): (x: number, z: number) => number {
  const ox = Math.ceil(Math.abs(reachX)) + 2;
  const oz = Math.ceil(Math.abs(reachZ)) + 2;
  const w = ox * 2 + 1;
  const corners = new Float64Array(w * (oz * 2 + 1));
  for (let b = -oz; b <= oz; b++) for (let a = -ox; a <= ox; a++) corners[(b + oz) * w + a + ox] = rnd(a * 157 + b * 311 + seed * 17, 3 + seed);
  return (x, z) => {
    const xi = Math.floor(x);
    const zi = Math.floor(z);
    if (xi < -ox || xi >= ox || zi < -oz || zi >= oz) return noise2(x, z, seed);
    const fx = x - xi;
    const fz = z - zi;
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);
    const at = (zi + oz) * w + xi + ox;
    const top = corners[at] + (corners[at + 1] - corners[at]) * sx;
    const bot = corners[at + w] + (corners[at + w + 1] - corners[at + w]) * sx;
    return top + (bot - top) * sz;
  };
}

/** Smooth value noise over the plane, in [0, 1). */
export function noise2(x: number, z: number, seed = 0): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fz = z - zi;
  const h = (a: number, b: number) => rnd(a * 157 + b * 311 + seed * 17, 3 + seed);
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const top = h(xi, zi) + (h(xi + 1, zi) - h(xi, zi)) * sx;
  const bot = h(xi, zi + 1) + (h(xi + 1, zi + 1) - h(xi, zi + 1)) * sx;
  return top + (bot - top) * sz;
}
