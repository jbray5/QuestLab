import { useFrame, useThree } from "@react-three/fiber";
import { Bloom, BrightnessContrast, DepthOfField, EffectComposer, HueSaturation, N8AO, Noise, SMAA, TiltShift, Vignette } from "@react-three/postprocessing";
import { BlendFunction, KernelSize } from "postprocessing";
import { useEffect } from "react";
import type * as THREE from "three";

import { Film } from "./Film";
import { grove } from "./grove/shader";
import { Lines } from "./Lines";
import { Shafts } from "./Shafts";
import { shadowHold } from "./warming";

/**
 * Shadows are drawn once a frame, by the frame's first render (Plan 157).
 *
 * The ambient-occlusion pass draws the see-through things again, twice, to keep its shading off
 * them, and for each of those three would redo every shadow map: with only the see-through
 * things in it, so the map left behind was empty, and the whole of it was cleared and blurred
 * three times a frame for one use.
 */
function ShadowsOnce() {
  const gl = useThree((st) => st.gl);
  useEffect(() => {
    const shadows = gl.shadowMap;
    return () => {
      shadows.autoUpdate = true;
    };
  }, [gl]);
  useFrame((st) => {
    // Held while shaders build (see Warmer): the maps stay as they are until it lets go.
    if (shadowHold.held) return;
    st.gl.shadowMap.autoUpdate = false;
    st.gl.shadowMap.needsUpdate = true;
  });
  return null;
}

/**
 * The post stack (Plan 112), in the order the image is built: ambient
 * occlusion on the raw frame so feet and wall bases get contact shadow, the
 * light in the air, bloom for the flames, the director's focus pull when a
 * figure is framed, the film curve, the grade, the vignette, and
 * anti-aliasing last (SMAA, in place of MSAA — multisampling and screen-space
 * AO do not mix).
 *
 * Depth of field is in world units in this postprocessing (6.36+): `focusRange` is
 * how many units either side of the target stay sharp — 3 units is 15 ft, a room.
 *
 * `focus` is the world point the camera is looking at when it matters — the
 * active figure's chest. With `cinema` off there is no depth of field at all,
 * for a DM who wants every corner sharp.
 *
 * `diorama` (Plan 149) is for a built outdoor scene: when nobody is framed the
 * top and bottom of the picture fall softly out of focus, the way a photograph
 * of a model on a table does, and the grade is a little deeper.
 *
 * The film curve (Plan 157, see `Film`) folds the brights over where they used
 * to be cut off flat, and leaves the rest of the picture as it was.
 *
 * `shafts` (Plan 157) is how much the sunlit air shows, for a place under leaves. 0 is none.
 *
 * `vivid` (Plan 164) is how far the grade goes toward a storybook's: more colour, a little more
 * light, and corners that fall off gently. 1 is a place with daylight and scene data; a place the
 * sky does not reach goes half the way, and keeps its shadows.
 */
export function Post({
  focus,
  cinema = true,
  fast = false,
  diorama = false,
  shafts = 0,
  lines = false,
  vivid: bright = 0,
}: {
  focus: THREE.Vector3 | [number, number, number] | null;
  cinema?: boolean;
  /** Fast mode (Plan 113): no ambient occlusion, no depth of field, no light in the air. */
  fast?: boolean;
  diorama?: boolean;
  shafts?: number;
  /** Plan 162 — the table has asked for this map as outlines on black. In fast mode it is only turned down. */
  lines?: boolean;
  vivid?: number;
}) {
  useEffect(() => {
    grove.outline.value = lines;
    return () => {
      grove.outline.value = false;
    };
  }, [lines]);
  // The outline look was settled on the deeper grade, and keeps it.
  const vivid = lines ? 0 : bright;
  const toward = (plain: number, full: number) => plain + (full - plain) * vivid;
  const target = focus && "x" in (focus as THREE.Vector3) ? ([(focus as THREE.Vector3).x, (focus as THREE.Vector3).y, (focus as THREE.Vector3).z] as [number, number, number]) : (focus as [number, number, number] | null);
  return (
    <>
      <ShadowsOnce />
      <EffectComposer multisampling={0}>
        {fast ? <></> : <N8AO aoRadius={0.6} intensity={3} distanceFalloff={0.9} quality="medium" halfRes />}
        {shafts > 0 && !fast ? <Shafts strength={shafts} /> : <></>}
        <Bloom luminanceThreshold={1} mipmapBlur intensity={0.85} radius={0.7} />
        {cinema && target && !fast ? <DepthOfField target={target} focusRange={diorama ? 4.5 : 3} bokehScale={diorama ? 2.6 : 2.2} /> : <></>}
        {cinema && diorama && !target && !fast ? <TiltShift offset={0.03} focusArea={0.66} feather={0.3} kernelSize={KernelSize.MEDIUM} /> : <></>}
        <Film />
        {/* The grade: a little contrast and colour, the way a game's final pass leaves it. */}
        <HueSaturation saturation={toward(diorama ? 0.2 : 0.14, 0.36)} />
        <BrightnessContrast brightness={toward(0.01, 0.02)} contrast={toward(diorama ? 0.16 : 0.09, 0.13)} />
        <Vignette eskil={false} offset={0.22} darkness={toward(diorama ? 0.92 : 0.8, 0.55)} />
        {lines ? <Lines plain={fast} /> : <></>}
        <SMAA />
        {/* Grain enough to break a smooth sky into film, not enough to see as dirt on it. */}
        {fast ? <></> : <Noise premultiply blendFunction={BlendFunction.SOFT_LIGHT} opacity={0.08} />}
      </EffectComposer>
    </>
  );
}
