/**
 * kindle — how a lamp with a ring of stones round it catches (Plan 163).
 *
 * Lit from dark, such a lamp does not simply come on. Light runs the round of
 * the stones, one to the next; then every stone throws its light in to the
 * middle at once; and when that arrives the lamp catches, with a flare. The
 * ring draws the light and the lamp holds off until it lands, so both read
 * the one clock kept here.
 *
 * A lamp found already burning (a late arrival, a floor come back to) is just
 * burning: only the change from dark to lit, seen happen on this map, plays.
 */
import * as THREE from "three";

/** The beats, in seconds: the round of the stones, the gathering in, the flare as it catches, the light dying off the stones. */
export const BEATS = { round: 2.3, gather: 1.0, flare: 1.4, fade: 0.8 };

/** When the lamp itself catches, in seconds from the moment it was lit. */
export const CATCH = BEATS.round + BEATS.gather;

/** A ring standing on the map: its middle, and where the lamp inside it burns once the lamp has said. */
export interface Ring {
  x: number;
  z: number;
  heart: THREE.Vector3;
  held: boolean;
}

const rings: Ring[] = [];
const clock = { key: "", lit: false, since: -Infinity };

/** A ring takes its place; the return takes it away again. */
export function standRing(x: number, z: number): [Ring, () => void] {
  const ring: Ring = { x, z, heart: new THREE.Vector3(x, 0, z), held: false };
  rings.push(ring);
  return [
    ring,
    () => {
      const i = rings.indexOf(ring);
      if (i >= 0) rings.splice(i, 1);
    },
  ];
}

/** The ring a lamp at this spot stands inside, if it stands inside one. */
export function ringRound(x: number, z: number): Ring | null {
  return rings.find((r) => Math.hypot(r.x - x, r.z - z) < 1) ?? null;
}

/**
 * Seconds since this map's lamps were lit from dark, as seen happen here;
 * Infinity when they are dark, or were burning already when the map came up.
 * Safe to ask any number of times a frame.
 */
export function sinceLit(key: string, now: number, lit: boolean): number {
  if (key !== clock.key) {
    clock.key = key;
    clock.lit = lit;
    clock.since = -Infinity;
  }
  if (lit && !clock.lit) clock.since = now;
  clock.lit = lit;
  return lit ? now - clock.since : Infinity;
}
