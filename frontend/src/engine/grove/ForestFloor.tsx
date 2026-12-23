import { useEffect, useMemo } from "react";
import * as THREE from "three";

import type { MapDef } from "../maps";
import { usePbr } from "../materials";
import type { GroundPlan } from "./plan";
import { patch, twins } from "./shader";

/**
 * The ground of a built outdoor scene (Plan 149).
 *
 * Two photoscanned grounds — grass and bare earth — blended by a mask, on one
 * plane that runs well past the map so the board has no edge. The mask is the
 * part that makes it this place and not any place: it is read from the map's
 * own picture, so the earth is trodden where the picture is open ground and
 * the grass grows where the picture is green. The picture is the plan; the
 * ground is built from it.
 *
 * The mask's three channels: red is how much bare earth, green is a slow
 * light-and-dark drift that breaks the tiling, blue is the shade under things
 * that stand over the ground.
 */
const TILE = 4.2;

export function ForestFloor({ map, plan, sunk = false, onClick }: { map: MapDef; plan: GroundPlan; /** Lie just under a picture laid on top. */ sunk?: boolean; onClick: (p: THREE.Vector3) => void }) {
  const grass = usePbr("forest", [1, 1]);
  const soil = usePbr("earth", [1, 1]);
  const mask = plan.mask;

  const reach = Math.max(map.w, map.h) + 90;
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(reach, reach, 1, 1);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    // Texture coordinates from the world, so the grain is the same size everywhere.
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / TILE, pos.getY(i) / TILE);
    uv.needsUpdate = true;
    return g;
  }, [reach]);
  useEffect(() => () => geo.dispose(), [geo]);

  const mat = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({
      map: grass.map,
      normalMap: grass.normalMap,
      roughnessMap: grass.roughnessMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughness: 1,
      metalness: 0,
      color: map.groundTint ?? "#c9cfb4",
    });
    const size = new THREE.Vector2(map.w, map.h);
    twins.ground?.(m, { mask, size, soil });
    return patch(m, "ground", (shader) => {
      shader.uniforms.uMask = { value: mask };
      shader.uniforms.uSize = { value: size };
      shader.uniforms.uMap2 = { value: soil.map };
      shader.uniforms.uNor2 = { value: soil.normalMap };
      shader.uniforms.uRough2 = { value: soil.roughnessMap };
      shader.vertexShader = shader.vertexShader
        .replace("void main() {", "uniform vec2 uSize;\nvarying vec2 vMaskUv;\nvoid main() {")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\n  vMaskUv = position.xy / uSize + 0.5;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "void main() {",
          "uniform sampler2D uMask;\nuniform sampler2D uMap2;\nuniform sampler2D uNor2;\nuniform sampler2D uRough2;\nvarying vec2 vMaskUv;\nvoid main() {",
        )
        .replace(
          "#include <map_fragment>",
          /* glsl */ `
          vec4 gMaskS = texture2D(uMask, clamp(vMaskUv, 0.0, 1.0));
          float gIn = step(0.0, vMaskUv.x) * step(vMaskUv.x, 1.0) * step(0.0, vMaskUv.y) * step(vMaskUv.y, 1.0);
          vec4 gA = texture2D(map, vMapUv);
          vec4 gA2 = texture2D(map, vMapUv * 0.37 + 0.31);
          gA = mix(gA, gA2, 0.35);
          vec4 gB = texture2D(uMap2, vMapUv * 1.37);
          // The earth wins first in the hollows of the grass: a ragged edge, not a gradient.
          float gK = smoothstep(0.38, 0.62, gMaskS.r * gIn + (gB.g - gA.g) * 0.5);
          diffuseColor *= mix(gA, gB * vec4(0.82, 0.78, 0.72, 1.0), gK);
          diffuseColor.rgb *= mix(0.7, 1.14, mix(0.5, gMaskS.g, gIn));
          diffuseColor.rgb *= 1.0 - gMaskS.b * 0.55 * gIn;
          `,
        )
        .replace(
          "#include <normal_fragment_maps>",
          THREE.ShaderChunk.normal_fragment_maps.replace(
            "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
            "vec3 mapN = mix(texture2D( normalMap, vNormalMapUv ), texture2D( uNor2, vNormalMapUv * 1.37 ), gK).xyz * 2.0 - 1.0;",
          ),
        )
        .replace(
          "#include <roughnessmap_fragment>",
          THREE.ShaderChunk.roughnessmap_fragment.replace(
            "vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );",
            "vec4 texelRoughness = mix(texture2D( roughnessMap, vRoughnessMapUv ), texture2D( uRough2, vRoughnessMapUv * 1.37 ), gK);",
          ),
        );
    });
  }, [grass, soil, mask, map.w, map.h, map.groundTint]);
  useEffect(() => () => mat.dispose(), [mat]);

  return (
    <mesh
      geometry={geo}
      material={mat}
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, sunk ? -0.03 : 0, 0]}
      receiveShadow
      onClick={(e) => {
        e.stopPropagation();
        onClick(e.point);
      }}
    />
  );
}
