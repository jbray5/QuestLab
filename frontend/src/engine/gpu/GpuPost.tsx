import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { ssgi } from "three/addons/tsl/display/SSGINode.js";
import { taau } from "three/addons/tsl/display/TAAUNode.js";
import { traa } from "three/addons/tsl/display/TRAANode.js";
import { add, clamp, diffuseColor, Fn, mrt, normalView, output, packNormalToRGB, pass, sample, saturation, screenUV, smoothstep, sRGBTransferEOTF, sRGBTransferOETF, unpackRGBToNormal, vec2, vec4, velocity } from "three/tsl";
import * as GPU from "three/webgpu";

/**
 * The picture's last passes on the WebGPU renderer (Plan 151), in place of `Post`.
 *
 * What the WebGL stack could not do is the point of the move: light that bounces off what it
 * lands on (screen-space global illumination, which also gives the contact shade the old ambient
 * occlusion pass gave), and an anti-aliasing pass that remembers the frames before, so leaves,
 * hair and thin rails stop crawling.
 *
 * The scene is drawn once into several buffers at a time (colour, the surfaces' own colour, their
 * facing, and how each pixel moved since the last frame); the passes read those. Only solid things
 * write the last three: a glow or a pane of glass has no surface for light to bounce off, and
 * would stamp its outline into the bounce if it wrote one.
 *
 * For measuring, `?gpuoff=` takes a comma list of passes to leave out (`gi`, `aa`, `bloom`,
 * `grade`), `?gpushow=` shows one buffer alone (`bounce`, `open`, `surface`, `facing`), and `?gpuscale=` draws the scene smaller and lets the anti-aliasing pass enlarge it.
 */
const ASKED = new URLSearchParams(window.location.search);
const OFF = new Set((ASKED.get("gpuoff") ?? "").split(","));
const SHOW = ASKED.get("gpushow");
const SCALE = Math.min(1, Math.max(0.4, Number(ASKED.get("gpuscale")) || 1));

/**
 * One shadow material stands in for every caster, and three hands it each caster's cut-out
 * threshold in turn through a setter that counts a change of material whenever a cut-out leaf
 * follows solid wood. Every caster then re-keys itself, every frame: a seventh of the frame here.
 * Each caster's shadow shader is already built for its own kind, so on shadow materials the
 * threshold is set without the count.
 */
function calmShadows(scene: GPU.Scene): () => void {
  type Shadowy = { isShadowPassMaterial?: boolean; _alphaTest: number };
  let held = scene.overrideMaterial as (GPU.Material & Shadowy) | null;
  const calmed = new WeakSet<object>();
  Object.defineProperty(scene, "overrideMaterial", {
    configurable: true,
    enumerable: true,
    get: () => held,
    set: (m: (GPU.Material & Shadowy) | null) => {
      if (m?.isShadowPassMaterial && !calmed.has(m)) {
        calmed.add(m);
        Object.defineProperty(m, "alphaTest", {
          configurable: true,
          enumerable: true,
          get: () => m._alphaTest,
          set: (v: number) => {
            m._alphaTest = v;
          },
        });
      }
      held = m;
    },
  });
  return () => {
    Object.defineProperty(scene, "overrideMaterial", { configurable: true, enumerable: true, writable: true, value: held });
  };
}

type Built = { material: { transparent: boolean } };
/** A buffer's value from a solid surface, and nothing at all from a see-through one. */
const solid = (value: unknown) => (Fn as unknown as (f: (b: Built) => unknown) => () => ReturnType<typeof vec4>)((b) => (b.material.transparent ? vec4(0) : vec4(value as ReturnType<typeof vec4>)))();

export default function GpuPost({ fast = false, diorama = false }: { /** Fast mode: no bounce light. */ fast?: boolean; /** A built outdoor scene: a deeper grade. */ diorama?: boolean }) {
  const gl = useThree((s) => s.gl) as unknown as GPU.WebGPURenderer;
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);

  const pipeline = useMemo(() => {
    const scenePass = pass(scene, camera);
    const buffers = mrt({ output, diffuseColor: solid(vec4(diffuseColor.rgb, 1)), normal: solid(vec4(packNormalToRGB(normalView), 1)), velocity: solid(vec4(velocity as unknown as ReturnType<typeof vec2>, 0, 1)) });
    // A see-through thing blends its nothing in, which leaves what is behind it as it was.
    for (const name of ["diffuseColor", "normal", "velocity"]) buffers.setBlendMode(name, new GPU.BlendMode(GPU.MaterialBlending));
    scenePass.setMRT(buffers);
    if (SCALE < 1) scenePass.setResolutionScale(SCALE);
    const colour = scenePass.getTextureNode("output");
    const surface = scenePass.getTextureNode("diffuseColor");
    const depth = scenePass.getTextureNode("depth");
    const facing = scenePass.getTextureNode("normal");
    const moved = scenePass.getTextureNode("velocity");
    // Eight bits are plenty for a colour and a direction; the default is sixteen.
    scenePass.getTexture("diffuseColor").type = GPU.UnsignedByteType;
    scenePass.getTexture("normal").type = GPU.UnsignedByteType;

    type Picture = ReturnType<typeof vec4>;
    let lit = colour as unknown as Picture;
    if (!fast && !OFF.has("gi")) {
      const facingAt = sample((uv) => unpackRGBToNormal(facing.sample(uv)));
      const bounce = ssgi(colour, depth, facingAt, camera as GPU.PerspectiveCamera);
      bounce.sliceCount.value = 2;
      bounce.stepCount.value = 8;
      // A few rooms' reach.
      bounce.radius.value = 8;
      bounce.giIntensity.value = Number(ASKED.get("gpugi")) || 8;
      // The pass answers with how open each point is; the light arriving from nearby surfaces is a second picture.
      const open = bounce.r;
      const arriving = bounce.getGINode().rgb;
      lit = vec4(add(colour.rgb.mul(open), surface.rgb.mul(arriving)), colour.a);
      // One buffer on its own, to see what a pass was given or made of it.
      if (SHOW === "bounce") lit = vec4(arriving, 1);
      if (SHOW === "open") lit = vec4(open, open, open, 1);
      if (SHOW === "surface") lit = vec4(surface.rgb, 1);
      if (SHOW === "facing") lit = vec4(facing.rgb, 1);
    }
    if (!OFF.has("aa")) lit = (SCALE < 1 ? taau(lit as unknown as typeof colour, depth, moved, camera) : traa(lit as unknown as typeof colour, depth, moved, camera)) as unknown as Picture;
    if (!OFF.has("bloom")) lit = lit.add(bloom(lit, 0.55, 0.7, 1)) as unknown as Picture;
    if (!OFF.has("grade")) {
      // The grade: a little colour and contrast, and the corners drawn in, as `Post` leaves it.
      // Colour and contrast are judged as the eye sees them, so they are worked on the screen's curve.
      const seen = sRGBTransferOETF(clamp(lit.rgb, 0, 1));
      const rich = saturation(seen, diorama ? 1.25 : 1.16);
      const firm = clamp(rich.sub(0.49).div(1 - (diorama ? 0.16 : 0.09)).add(0.5), 0, 1);
      const dark = diorama ? 0.92 : 0.8;
      const corner = smoothstep(0.8, 0.22 * 0.799, screenUV.sub(vec2(0.5)).length().mul(dark + 0.22));
      const back = sRGBTransferEOTF(firm) as unknown as typeof firm;
      lit = vec4(back.mul(corner), lit.a);
    }
    const out = new GPU.RenderPipeline(gl);
    out.outputNode = lit;
    return out;
  }, [gl, scene, camera, fast, diorama]);

  useEffect(() => () => pipeline.dispose(), [pipeline]);
  useEffect(() => calmShadows(scene), [scene]);
  // Priority 1: this draws the frame, in place of the renderer's own plain draw.
  useFrame(() => pipeline.render(), 1);
  return null;
}
