import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { Bedrock as Plan, MapDef } from "../maps";
import { usePbr } from "../materials";
import { rockShapes } from "./rockPlan";
import { patch, seeThrough } from "./shader";

/**
 * The rock a place is cut from (Plan 156): walls where the plan says the rock
 * ends, the rock's own top behind them, and a roof over the open ground.
 *
 * It is cut the way a model is. Whatever rock stands between the camera and
 * what it is looking at drops to a low rim, and where it is cut away its plan
 * shows dark on the floor, so it still reads as solid. The roof is only there
 * from under it: it faces down, and it lifts away as the camera climbs past
 * the top of the walls, so looking down always finds the floor.
 */
/** How far over the top of the rock the camera is when the roof starts to go, and when it is gone. */
const LIFT_FROM = 0.5;
const LIFT_GONE = 2;

export function Bedrock({ map, bedrock }: { map: MapDef; bedrock: Plan }) {
  const stone = usePbr("cliff", [1, 1]);
  const shapes = useMemo(() => rockShapes(map, bedrock), [map, bedrock]);
  const roof = useRef<THREE.Mesh>(null);
  const mats = useMemo(() => {
    const stony = (side: THREE.Side) =>
      new THREE.MeshStandardMaterial({ map: stone.map, normalMap: stone.normalMap, roughnessMap: stone.roughnessMap, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 1, vertexColors: true, color: "#b7ada0", side });
    // 0 the roof is whole, 1 it is gone: thinned to nothing through a dither, not popped.
    const lift = { value: 0 };
    const over = patch(stony(THREE.FrontSide), "lift", (shader) => {
      shader.uniforms.uLift = lift;
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform float uLift;\nvoid main() {")
        .replace(
          "#include <clipping_planes_fragment>",
          "#include <clipping_planes_fragment>\n  if (uLift > fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;",
        );
    });
    over.userData.lift = lift;
    return {
      rock: seeThrough(stony(THREE.DoubleSide), { above: 0.8, crisp: true }),
      // No window through the roof: only the part of it against the lens steps aside.
      roof: seeThrough(over, { near: 2.2, size: 0.001 }),
      core: new THREE.MeshBasicMaterial({ color: "#060508" }),
    };
  }, [stone]);
  useFrame(({ camera }) => {
    const t = Math.min(1, Math.max(0, (camera.position.y - bedrock.h - LIFT_FROM) / (LIFT_GONE - LIFT_FROM)));
    const mesh = roof.current;
    if (!mesh) return;
    ((mesh.material as THREE.Material).userData.lift as { value: number }).value = t * t * (3 - 2 * t);
    mesh.visible = t < 1;
  });
  useEffect(
    () => () => {
      shapes.rock.dispose();
      shapes.core.dispose();
      shapes.roof?.dispose();
    },
    [shapes],
  );
  useEffect(
    () => () => {
      mats.rock.dispose();
      mats.roof.dispose();
      mats.core.dispose();
    },
    [mats],
  );
  return (
    <>
      <mesh geometry={shapes.rock} material={mats.rock} castShadow receiveShadow />
      <mesh geometry={shapes.core} material={mats.core} />
      {shapes.roof && <mesh ref={roof} geometry={shapes.roof} material={mats.roof} />}
    </>
  );
}
