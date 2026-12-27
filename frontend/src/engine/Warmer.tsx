import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";

import { setWarming, shadowHold } from "./warming";

/**
 * Has the shaders for whatever has just arrived built before it is first drawn.
 *
 * A browser builds a shader the first time something is drawn with it, and the page stands still
 * while it does. A scene's worth built that way, one after another, was most of the wait at a
 * frozen picture: half a minute on a first visit to a floor. Asked for ahead of time they are built
 * side by side, off the page's own thread. So each frame this looks for anything not yet drawn,
 * keeps it out of the picture, asks for its shaders, and lets it in once they are all ready.
 *
 * Two cases:
 *
 * - New things, the lights as they were. What is already on screen keeps moving; the new things
 *   join it when their shaders are ready.
 * - A new light among things already drawn. Every lit shader is written for the number of lights,
 *   so all of them are due again. The light is kept out for one more frame, drawing stops (the
 *   picture holds still; the page does not), the whole scene's shaders are built for the new
 *   count, and drawing starts again with the light in.
 *
 * What is held back is taken off every layer rather than made invisible: `visible` belongs to the
 * components, layers to nobody else here. While anything is held the shadow pass rests too: its
 * own shaders, first used behind a full queue, would hold the page for seconds.
 *
 * It also keeps one see-through speck in the scene from the first frame. The ambient-occlusion
 * pass adds a pass of its own the first time it finds anything see-through; with the speck there it
 * does so while the canvas is still empty and idle, not later behind a queue of other shaders.
 *
 * Not covered: a light going away (nothing new arrives to notice in time; the shaders are rebuilt
 * on the spot, as before), and the small depth shaders the shadow pass adds when a batch is let in.
 */
type Drawn = THREE.Object3D & { material?: THREE.Material | THREE.Material[] };

interface Held {
  object: THREE.Object3D;
  layers: number;
}

/** The slice of the renderer's bookkeeping this reads: the program a material was last given. */
interface Program {
  isReady(): boolean;
}

// The post stack draws the scene into a buffer, and a shader built for a buffer is not the one
// built for the screen: the build is asked for with a buffer bound, as the drawing will be.
const BUFFER = new THREE.WebGLRenderTarget(1, 1);

/** Frames to keep saying "busy" after a batch is let in: the shadow pass's own shaders land there. */
const TAIL = 4;
/** How often a stopped picture asks whether its shaders are ready, in milliseconds. */
const ASK_MS = 40;
/** A stopped picture starts again after this long whatever the answer: a lost context must not leave it stopped. */
const GIVE_UP_MS = 45000;

function materialsOf(o: Drawn): THREE.Material[] {
  const m = o.material;
  return !m ? [] : Array.isArray(m) ? m : [m];
}

function drawable(o: THREE.Object3D): o is Drawn {
  const k = o as THREE.Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
  return !!(k.isMesh || k.isPoints || k.isLine || k.isSprite);
}

export function Warmer() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const internal = useThree((s) => s.internal);
  const invalidate = useThree((s) => s.invalidate);
  // Materials and lights this has met: never asked about twice.
  const known = useRef(new WeakSet<object>());
  const held = useRef<Held[]>([]);
  const waiting = useRef(new Set<THREE.Material>());
  const total = useRef(0);
  const tail = useRef(0);
  // The shadow pass's own setting, kept while it rests.
  const shadows = useRef<boolean | null>(null);
  // A stopped picture: the lights it is waiting to let in, and the timer that asks.
  const stopped = useRef<{ lights: Held[]; timer: number; since: number } | null>(null);

  // A canvas that goes away mid-build leaves nothing hidden, nothing stopped and nobody waiting on it.
  useEffect(() => {
    const holding = held;
    const resting = shadows;
    const stop = stopped;
    return () => {
      for (const h of holding.current) h.object.layers.mask = h.layers;
      holding.current = [];
      if (stop.current) {
        window.clearTimeout(stop.current.timer);
        for (const l of stop.current.lights) l.object.layers.mask = l.layers;
        stop.current = null;
        internal.active = true;
      }
      if (resting.current !== null) gl.shadowMap.autoUpdate = resting.current;
      resting.current = null;
      shadowHold.held = false;
      setWarming(null);
    };
  }, [gl, internal]);

  useFrame(() => {
    if (stopped.current) return;

    const rest = () => {
      if (shadows.current !== null) return;
      shadows.current = gl.shadowMap.autoUpdate;
      gl.shadowMap.autoUpdate = false;
      gl.shadowMap.needsUpdate = false;
      shadowHold.held = true;
    };
    const build = () => {
      const target = gl.getRenderTarget();
      gl.setRenderTarget(BUFFER);
      try {
        gl.compile(scene, camera);
      } finally {
        gl.setRenderTarget(target);
      }
    };
    /** Drop from the waiting list whatever is ready. True when nothing is left. */
    const ready = (): boolean => {
      for (const m of [...waiting.current]) {
        const program = (gl.properties.get(m) as { currentProgram?: Program }).currentProgram;
        // No program at all: nothing was built for it (not a thing that is drawn), so nothing to wait for.
        if (!program || program.isReady()) waiting.current.delete(m);
      }
      setWarming({ busy: true, ready: total.current - waiting.current.size, total: total.current });
      return waiting.current.size === 0;
    };
    const letIn = () => {
      for (const h of held.current) h.object.layers.mask = h.layers;
      held.current = [];
      if (shadows.current !== null) {
        gl.shadowMap.autoUpdate = shadows.current;
        gl.shadowMap.needsUpdate = true;
        shadows.current = null;
        shadowHold.held = false;
      }
      tail.current = TAIL;
    };

    // What has arrived since the last frame: things to draw with a material not met before, and lights.
    const lights: THREE.Object3D[] = [];
    let fresh = false;
    let drawn = false;
    scene.traverse((o) => {
      if ((o as THREE.Object3D & { isLight?: boolean }).isLight) {
        if (!known.current.has(o)) {
          known.current.add(o);
          if (o.layers.mask !== 0) lights.push(o);
        }
        return;
      }
      if (!drawable(o) || o.layers.mask === 0) return;
      let unmet = false;
      for (const m of materialsOf(o)) {
        if (known.current.has(m)) {
          // Something new drawn with a material that is still being built waits with the rest.
          if (waiting.current.has(m)) unmet = true;
          continue;
        }
        known.current.add(m);
        waiting.current.add(m);
        unmet = true;
      }
      if (unmet) {
        held.current.push({ object: o, layers: o.layers.mask });
        o.layers.mask = 0;
        fresh = true;
      } else {
        drawn = true;
      }
    });

    if (lights.length && drawn) {
      // A light among things already drawn: keep it out of this frame, then stop and build for it.
      const kept = lights.map((object) => ({ object, layers: object.layers.mask }));
      for (const l of kept) l.object.layers.mask = 0;
      rest();
      setWarming({ busy: true, ready: 0, total: Math.max(1, total.current) });
      const ask = () => {
        const s = stopped.current;
        if (!s) return;
        if (ready() || performance.now() - s.since > GIVE_UP_MS) {
          waiting.current.clear();
          stopped.current = null;
          letIn();
          internal.active = true;
          invalidate();
          return;
        }
        s.timer = window.setTimeout(ask, ASK_MS);
      };
      const rebuild = () => {
        const s = stopped.current;
        if (!s) return;
        // This frame has been drawn without the light. No more are drawn until the shaders are in.
        internal.active = false;
        for (const l of s.lights) l.object.layers.mask = l.layers;
        s.lights = [];
        scene.traverse((o) => {
          if (drawable(o)) for (const m of materialsOf(o)) waiting.current.add(m);
        });
        total.current = Math.max(total.current, waiting.current.size);
        build();
        ask();
      };
      stopped.current = { lights: kept, since: performance.now(), timer: window.setTimeout(rebuild, 0) };
      return;
    }
    if (fresh) {
      rest();
      build();
      total.current = Math.max(total.current, waiting.current.size);
    }
    if (waiting.current.size) {
      if (ready()) letIn();
    } else if (tail.current > 0) {
      tail.current -= 1;
      if (tail.current === 0) {
        total.current = 0;
        setWarming(null);
      }
    }
  });
  return (
    <mesh position={[0, -500, 0]} frustumCulled={false}>
      <planeGeometry args={[0.001, 0.001]} />
      <meshBasicMaterial transparent opacity={0} colorWrite={false} depthWrite={false} fog={false} toneMapped={false} />
    </mesh>
  );
}
