import * as THREE from "three";

import type { MapDef } from "../maps";

/**
 * The day on the DM's darkness dial (Plan 149): what the sky, the sun and the
 * air are doing at each point between noon and night. Kept apart from the
 * lights that use it so the scene can ask the same question (how much day is
 * left?) without drawing anything.
 *
 * The colours are a storybook's, not a photograph's (Plan 164): a warm sun
 * against a blue sky's fill, so what is lit and what is shaded differ in colour
 * and not only in brightness; a rose-gold evening; and a night that is deep
 * blue, never grey.
 */
const NIGHT_SKY = new THREE.Color("#0d1738");
const EMBER = new THREE.Color("#ff8f5e");
const MOON = new THREE.Color("#8fa8ff");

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
  // A place that gives its sky as night-black has no day sky over it: its colour is left as given.
  const open = smooth(0.1, 0.4, sky.getHSL({ h: 0, s: 0, l: 0 }).l);
  // The haze is half the map's own colour and half a cool mint: far things go blue-green, the way they do in a painting.
  if (!overcast) sky.lerp(new THREE.Color("#bfe6dc"), 0.55 * open);
  if (overcast) sky.lerp(new THREE.Color("#8e979c"), 0.6);
  // The sky goes rose and gold before it goes to night.
  const bg = sky.clone().lerp(new THREE.Color("#f0a273"), smooth(0.15, 0.45, night) * (1 - smooth(0.45, 0.75, night)) * 0.65).lerp(NIGHT_SKY, smooth(0.35, 0.9, night));
  const sun = new THREE.Color(overcast ? "#c9d2e0" : (map.sun ?? "#ffe3b0"));
  sun.lerp(EMBER, smooth(0.12, 0.5, night)).lerp(MOON, smooth(0.5, 0.82, night));
  return {
    night,
    /** Daylight left, for the things that glow less or more by it. */
    day: 1 - smooth(0.2, 0.85, night),
    bg,
    sun,
    sunPower: (overcast ? 1.2 : 4.4) * (1 - 0.8 * smooth(0.25, 0.85, night)),
    skyLight: new THREE.Color(overcast ? "#cfdcc0" : "#c2dcff").lerp(new THREE.Color("#4458a8"), smooth(0.3, 0.85, night)),
    earthLight: new THREE.Color(overcast ? "#4d4230" : "#5d5a2e").lerp(new THREE.Color("#0c0f1c"), smooth(0.3, 0.85, night)),
    skyPower: 0.62 - 0.34 * smooth(0.25, 0.9, night),
    env: (overcast ? 0.4 : 0.8) * (1 - 0.86 * smooth(0.2, 0.85, night)),
    // Thinner by day than it was: seen from above, haze lies over the whole floor and takes its colour out.
    haze: (map.fog ?? 0.008) * (0.72 + 1.88 * smooth(0.3, 0.9, night)) * (overcast ? 1.6 : 1),
    zenith: sky.clone().lerp(new THREE.Color("#4f9dea"), overcast ? 0.1 : 0.72 * open).lerp(new THREE.Color("#070b22"), smooth(0.3, 0.9, night)),
    /** How far the stars are out, 0 to 1. */
    stars: overcast ? 0 : smooth(0.45, 0.9, night),
    glow: sun.clone().multiplyScalar(overcast ? 0.1 : 0.5 * (1 - 0.7 * smooth(0.5, 0.9, night))),
  };
}
