import { useFrame, useThree } from "@react-three/fiber";
import { Suspense } from "react";
import * as THREE from "three";

import type { MapDef } from "../maps";
import { underground } from "../maps";
import { Bedrock } from "./Bedrock";
import { Blooms, DeepBlooms } from "./Blooms";
import { CanopyLeaves } from "./Canopy";
import { Dressing } from "./Dressing";
import { Drift } from "./Drift";
import { GreatWall } from "./Hollow";
import { ForestFloor } from "./ForestFloor";
import { Lamps, Optional } from "./Lamps";
import { useGroundPlan } from "./plan";
import { grove } from "./shader";
import { Timber } from "./Timber";
import { Trees } from "./Tree";
import { Plants, Undergrowth } from "./Undergrowth";
import { Wild } from "./Wild";

/**
 * Everything a map's scene data builds (Plan 149): the ground and what grows
 * on it, the raised floors and the ways between them, the great trunk and the
 * wood beyond, the leaves overhead, and the lamps.
 */
const _size = new THREE.Vector2();

/** Keeps the shared shader values current: the clock, the daylight, and what the camera is looking at. */
function GroveClock({ day }: { day: number }) {
  const controls = useThree((s) => s.controls) as { target: THREE.Vector3 } | null;
  useFrame(({ clock, camera, gl }) => {
    grove.time.value = clock.elapsedTime;
    grove.day.value = day;
    gl.getDrawingBufferSize(_size);
    grove.res.value.copy(_size);
    grove.see.value.z = controls ? camera.position.distanceTo(controls.target) : 1e6;
  });
  return null;
}

/** The built ground: earth and grass from the picture's plan, and everything planted in it. */
function Ground({ map, around, onClick }: { map: MapDef; /** Only round the outside: the map's own picture is the floor. */ around: boolean; onClick: (p: THREE.Vector3) => void }) {
  const plan = useGroundPlan(map);
  return (
    <>
      <ForestFloor map={map} plan={plan} sunk={around} onClick={onClick} />
      {/* Nothing grows where the only light is a lamp's. */}
      {map.light !== "torches" && <Undergrowth map={map} plan={plan} around={around} />}
      {map.light !== "torches" && <Blooms map={map} plan={plan} around={around} />}
      {/* Photoscans from a CDN: the place stands without them if they will not come. */}
      {map.light !== "torches" && (
        <Optional>
          <Suspense fallback={null}>
            <Plants map={map} plan={plan} around={around} />
          </Suspense>
        </Optional>
      )}
    </>
  );
}

export function Grove({
  map,
  built,
  day,
  onClick,
}: {
  map: MapDef;
  /** Build the ground too; otherwise the caller has laid the picture down. */
  built: boolean;
  /** How much daylight is left, 1 to 0. */
  day: number;
  onClick: (p: THREE.Vector3) => void;
}) {
  return (
    <>
      <GroveClock day={day} />
      {/* On the picture the wood still stands round it: the picture is a clearing, not a card on a table. */}
      {(built || map.surface === "built") && <Ground map={map} around={!built} onClick={onClick} />}
      <Timber map={map} painted={!built} onClick={onClick} />
      <Dressing map={map} />
      <Trees map={map} />
      <Wild map={map} />
      {map.bedrock && <Bedrock map={map} bedrock={map.bedrock} />}
      {map.hollow && <GreatWall map={map} hollow={map.hollow} onClick={onClick} />}
      {map.canopy && <CanopyLeaves map={map} canopy={map.canopy} />}
      {!!map.lamps?.length && <Lamps map={map} />}
      {/* Where the sky does not reach, what grows is the kind that gives its own light, along the foot of the walls. */}
      {underground(map) && <DeepBlooms map={map} />}
      <Drift map={map} />
    </>
  );
}
