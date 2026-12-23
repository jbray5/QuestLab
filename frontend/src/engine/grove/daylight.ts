import * as THREE from "three";

import type { MapDef } from "../maps";

/**
 * The day on the DM's darkness dial (Plan 149): what the sky, the sun and the
 * air are doing at each point between noon and night. Kept apart from the
 * lights that use it so the scene can ask the same question (how much day is
 * left?) without drawing anything.
 */
const NIGHT_SKY = new THREE.Color("#0a111d");
const EMBER = new THREE.Color("#ff9a55");
const MOON = new THREE.Color("#7f9fe6");

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** What the sky, the sun and the air are doing at a point on the dial (0 day, 1 night). */
export function groveLight(map: MapDef, darkness: number, overcast: boolean) {
  const night = clamp01(darkness);
  const sky = new THREE.Color(map.sky ?? "#b7c6a2");
  if (overcast) sky.lerp(new THREE.Color("#8e979c"), 0.6);
  // The sky goes gold before it goes dark.
  const bg = sky.clone().lerp(new THREE.Color("#c99a62"), smooth(0.15, 0.45, night) * (1 - smooth(0.45, 0.75, night)) * 0.55).lerp(NIGHT_SKY, smooth(0.35, 0.9, night));
  const sun = new THREE.Color(overcast ? "#c9d2e0" : (map.sun ?? "#ffe3b0"));
  sun.lerp(EMBER, smooth(0.12, 0.5, night)).lerp(MOON, smooth(0.5, 0.82, night));
  return {
    night,
    /** Daylight left, for the things that glow less or more by it. */
    day: 1 - smooth(0.2, 0.85, night),
    bg,
    sun,
    sunPower: (overcast ? 1.2 : 4.4) * (1 - 0.8 * smooth(0.25, 0.85, night)),
    skyLight: new THREE.Color("#cfdcc0").lerp(new THREE.Color("#3a4d78"), smooth(0.3, 0.85, night)),
    earthLight: new THREE.Color("#4d4230").lerp(new THREE.Color("#0b0d12"), smooth(0.3, 0.85, night)),
    skyPower: 0.62 - 0.34 * smooth(0.25, 0.9, night),
    env: (overcast ? 0.4 : 0.8) * (1 - 0.86 * smooth(0.2, 0.85, night)),
    haze: (map.fog ?? 0.008) * (1 + 1.6 * smooth(0.3, 0.9, night)) * (overcast ? 1.6 : 1),
    zenith: sky.clone().lerp(new THREE.Color("#7fa6c9"), overcast ? 0.1 : 0.55).lerp(new THREE.Color("#060a14"), smooth(0.3, 0.9, night)),
    glow: sun.clone().multiplyScalar(overcast ? 0.1 : 0.5 * (1 - 0.7 * smooth(0.5, 0.9, night))),
  };
}
