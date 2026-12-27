import { Bloom, BrightnessContrast, DepthOfField, EffectComposer, HueSaturation, N8AO, Noise, SMAA, TiltShift, Vignette } from "@react-three/postprocessing";
import { BlendFunction, KernelSize } from "postprocessing";
import type * as THREE from "three";

/**
 * The post stack (Plan 112), in the order the image is built: ambient
 * occlusion on the raw frame so feet and wall bases get contact shadow, bloom
 * for the flames, the director's focus pull when a figure is framed, the
 * vignette, and anti-aliasing last (SMAA, in place of MSAA — multisampling
 * and screen-space AO do not mix).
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
 */
export function Post({
  focus,
  cinema = true,
  fast = false,
  diorama = false,
}: {
  focus: THREE.Vector3 | [number, number, number] | null;
  cinema?: boolean;
  /** Fast mode (Plan 113): no ambient occlusion, no depth of field. */
  fast?: boolean;
  diorama?: boolean;
}) {
  const target = focus && "x" in (focus as THREE.Vector3) ? ([(focus as THREE.Vector3).x, (focus as THREE.Vector3).y, (focus as THREE.Vector3).z] as [number, number, number]) : (focus as [number, number, number] | null);
  return (
    <EffectComposer multisampling={0}>
      {fast ? <></> : <N8AO aoRadius={0.6} intensity={3} distanceFalloff={0.9} quality="medium" halfRes />}
      <Bloom luminanceThreshold={1} mipmapBlur intensity={0.85} radius={0.7} />
      {cinema && target && !fast ? <DepthOfField target={target} focusRange={diorama ? 4.5 : 3} bokehScale={diorama ? 2.6 : 2.2} /> : <></>}
      {cinema && diorama && !target && !fast ? <TiltShift offset={0.03} focusArea={0.66} feather={0.3} kernelSize={KernelSize.MEDIUM} /> : <></>}
      {/* The grade: a little contrast and colour, the way a game's final pass leaves it. */}
      <HueSaturation saturation={diorama ? 0.2 : 0.14} />
      <BrightnessContrast brightness={0.01} contrast={diorama ? 0.16 : 0.09} />
      <Vignette eskil={false} offset={0.22} darkness={diorama ? 0.92 : 0.8} />
      <SMAA />
      {fast ? <></> : <Noise premultiply blendFunction={BlendFunction.SOFT_LIGHT} opacity={0.18} />}
    </EffectComposer>
  );
}
