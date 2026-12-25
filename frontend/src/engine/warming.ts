import { useSyncExternalStore } from "react";

/**
 * How far the scene's shaders have got (see `Warmer`): read by the loading curtain, which
 * stays up until what has arrived can also be drawn.
 */
export interface Warming {
  /** Something has arrived that cannot be drawn yet. */
  busy: boolean;
  /** Of `total` materials waiting, how many are ready. */
  ready: number;
  total: number;
}

const IDLE: Warming = { busy: false, ready: 0, total: 0 };
let now: Warming = IDLE;
const heard = new Set<() => void>();

/** Say where the warm-up stands. Unchanged news is not passed on. */
export function setWarming(next: Warming | null): void {
  const to = next ?? IDLE;
  if (to.busy === now.busy && to.ready === now.ready && to.total === now.total) return;
  now = to;
  for (const hear of heard) hear();
}

function subscribe(hear: () => void): () => void {
  heard.add(hear);
  return () => {
    heard.delete(hear);
  };
}

/** Where the warm-up stands, for a component outside the canvas. */
export function useWarming(): Warming {
  return useSyncExternalStore(subscribe, () => now);
}

/**
 * Whether the shadow maps are being held as they are (Plan 157). The warm-up holds them while
 * shaders build; the post stack, which otherwise asks for them once a frame, leaves them be.
 */
export const shadowHold = { held: false };
