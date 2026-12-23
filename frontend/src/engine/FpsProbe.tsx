import { useProgress } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useRef } from "react";

import { useWarming } from "./warming";

/**
 * Says so if the machine is not keeping up (Plan 113). Renders nothing.
 *
 * It measures the scene, not the load: it waits until nothing has been
 * streaming in or having its shaders built for a while, and a frame that stalls (a model being unpacked, a
 * shader being built) is left out of the count rather than read as a slow
 * machine. A long download must never cost a fast machine its shadows.
 */
export function FpsProbe({
  onSlow,
  after = 4000,
  span = 4000,
  threshold = 24,
}: {
  onSlow: (fps: number) => void;
  /** Milliseconds of quiet (nothing loading) before the count starts. */
  after?: number;
  /** Milliseconds of running frames to count over. */
  span?: number;
  threshold?: number;
}) {
  const building = useWarming().busy;
  const quiet = useRef(0);
  const counted = useRef(0);
  const frames = useRef(0);
  const done = useRef(false);
  useFrame((_, dt) => {
    if (done.current) return;
    const ms = dt * 1000;
    // Read each frame, not subscribed to: the loaders report from inside other components' renders.
    if (building || useProgress.getState().active) {
      // Something is still arriving: start again once it has all landed.
      quiet.current = 0;
      counted.current = 0;
      frames.current = 0;
      return;
    }
    // A stalled frame is the page working, not the scene running.
    if (ms > 250) return;
    if (quiet.current < after) {
      quiet.current += ms;
      return;
    }
    frames.current += 1;
    counted.current += ms;
    if (counted.current >= span) {
      done.current = true;
      const fps = frames.current / (counted.current / 1000);
      if (fps < threshold) onSlow(fps);
    }
  });
  return null;
}
