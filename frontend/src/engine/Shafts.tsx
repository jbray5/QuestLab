import { useThree } from "@react-three/fiber";
import { Effect, EffectAttribute } from "postprocessing";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

/**
 * Light in the air (Plan 157): where the sun comes through the leaves it is
 * seen before it lands, as shafts, and where the leaves stop it the air is dark.
 *
 * One pass over the finished frame. For each pixel it walks from the camera
 * to whatever that pixel shows, asking the sun's own shadow map at each step
 * whether that point of air is lit, and adds up the light that is. Nothing in
 * the scene is drawn again: the shadow map is the one the ground's shadows
 * already come from.
 */
const FRAG = /* glsl */ `
uniform sampler2D uShadow;
uniform mat4 uToShadow;
uniform mat4 uProjInv;
uniform mat4 uViewInv;
uniform vec3 uEye;
uniform vec3 uToSun;
uniform vec3 uTint;
uniform float uAir;
uniform float uTop;
uniform float uReach;

float shaftLit(vec3 p) {
  vec4 s = uToShadow * vec4(p, 1.0);
  vec3 c = s.xyz / s.w;
  // Outside the map the sun is taken as unhindered: open country beyond the board.
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
  float d = texture2D(uShadow, c.xy).r;
  return step(c.z - 0.0015, d);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 v = uProjInv * ndc;
  v /= v.w;
  vec3 world = (uViewInv * v).xyz;
  vec3 ray = world - uEye;
  float far = min(length(ray), uReach);
  vec3 dir = normalize(ray);
  float stride = far / float(SHAFT_STEPS);
  // Each pixel starts its walk a different fraction of a step in, so the steps never line up into bands.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 p = uEye + dir * stride * jitter;
  float sum = 0.0;
  for (int i = 0; i < SHAFT_STEPS; i++) {
    // The air thins with height: the haze lies under the leaves, not over them.
    float thick = 1.0 - smoothstep(uTop * 0.55, uTop, p.y);
    sum += shaftLit(p) * thick;
    p += dir * stride;
  }
  // Looking toward the light the air glows most; from any side a little still shows.
  float toward = max(0.0, dot(dir, uToSun));
  float phase = 0.13 + 1.9 * pow(toward, 4.0);
  vec3 air = uTint * (sum * stride * uAir * phase);
  outputColor = vec4(inputColor.rgb + air, inputColor.a);
}
`;

class ShaftsEffect extends Effect {
  scene: THREE.Scene;
  eye: THREE.Camera;
  sun: THREE.DirectionalLight | null = null;
  strength: number;

  constructor(scene: THREE.Scene, camera: THREE.Camera, strength: number, top: number, reach: number) {
    super("ShaftsEffect", FRAG, {
      // Its own pass: what follows (the bloom, the soft focus) must be given the lit air, not the frame before it.
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      defines: new Map([["SHAFT_STEPS", "22"]]),
      uniforms: new Map<string, THREE.Uniform>([
        ["uShadow", new THREE.Uniform(null)],
        ["uToShadow", new THREE.Uniform(new THREE.Matrix4())],
        ["uProjInv", new THREE.Uniform(new THREE.Matrix4())],
        ["uViewInv", new THREE.Uniform(new THREE.Matrix4())],
        ["uEye", new THREE.Uniform(new THREE.Vector3())],
        ["uToSun", new THREE.Uniform(new THREE.Vector3(0, 1, 0))],
        ["uTint", new THREE.Uniform(new THREE.Color())],
        ["uAir", new THREE.Uniform(0)],
        ["uTop", new THREE.Uniform(top)],
        ["uReach", new THREE.Uniform(reach)],
      ]),
    });
    this.scene = scene;
    this.eye = camera;
    this.strength = strength;
  }

  /** The light whose shadow the ground takes: the sun, or the moon after dark. */
  private find(): THREE.DirectionalLight | null {
    let found: THREE.DirectionalLight | null = null;
    this.scene.traverse((o) => {
      const l = o as THREE.DirectionalLight;
      if (!found && l.isDirectionalLight && l.castShadow) found = l;
    });
    return found;
  }

  update(): void {
    const u = this.uniforms;
    if (!this.sun || !this.sun.parent) this.sun = this.find();
    const sun = this.sun;
    const map = sun?.shadow.map?.texture ?? null;
    if (!sun || !map) {
      u.get("uAir")!.value = 0;
      return;
    }
    u.get("uShadow")!.value = map;
    (u.get("uToShadow")!.value as THREE.Matrix4).copy(sun.shadow.matrix);
    (u.get("uProjInv")!.value as THREE.Matrix4).copy(this.eye.projectionMatrixInverse);
    (u.get("uViewInv")!.value as THREE.Matrix4).copy(this.eye.matrixWorld);
    (u.get("uEye")!.value as THREE.Vector3).setFromMatrixPosition(this.eye.matrixWorld);
    (u.get("uToSun")!.value as THREE.Vector3).copy(sun.position).sub(sun.target.position).normalize();
    (u.get("uTint")!.value as THREE.Color).copy(sun.color);
    u.get("uAir")!.value = this.strength * sun.intensity;
  }
}

/**
 * `strength` is how much the lit air adds per unit walked, `top` the height the haze thins out by
 * (world units), `reach` how far from the camera it is followed.
 */
export function Shafts({ strength = 0.005, top = 9, reach = 70 }: { strength?: number; top?: number; reach?: number }) {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const effect = useMemo(() => new ShaftsEffect(scene, camera, strength, top, reach), [scene, camera, strength, top, reach]);
  useEffect(() => () => effect.dispose(), [effect]);
  return <primitive object={effect} dispose={null} />;
}
