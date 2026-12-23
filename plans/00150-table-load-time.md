# Plan 00150 — The immersive table: opening it, and changing floors, without the long wait

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-23
**Last updated:** 2026-12-23
**Implemented by:** Claude
**Branch:** `fix/table-load`, cut from `main` at `bda8285`.

---

## Purpose
Opening the 3D table took about half a minute, each floor change took nearly as long, and the
party sometimes stood in its rest pose with arms out. All three were the engine's own doing, not
the network's. This plan removes the causes. Frontend only: no schema, no API, no new packages.

---

## Progress
- [x] Measured a cold open and each floor change (CPU profile, per-shader timing)
- [x] `Warmer`: shaders are built ahead of first use, side by side, with new things held out of the picture until they are ready
- [x] One canvas for the whole sitting: a floor change swaps the scene inside it
- [x] The ground plan is worked out once per map and picture; its noise costs a fraction
- [x] The party has a Suspense boundary of its own; the curtain waits for it
- [x] `FpsProbe` measures the scene, not the load
- [x] A figure's first pose is counted in drawn frames, not on a clock
- [x] The HUD fetches the party's figures ahead of time on a screen that has opened the 3D table before
- [x] Docs: immersive guide ("How it loads")

---

## Surprises and Discoveries
- **The wait was shader builds, not downloads.** On a cold open, 34 of 66 seconds were the browser
  building about 80 shader programs one at a time, each on first use, with the page frozen. A
  further 15 were the ground plan being worked out about ten times over.
- **Why ten times.** A component inside a Suspense boundary that has not committed yet loses its
  `useMemo` work every time a sibling's file lands and React renders the boundary again. Everything
  heavy in the scene was being rebuilt once per arriving file.
- **A light arriving late rebuilds every lit shader.** Three writes the number of lights into each
  lit shader. A lamp whose model lands after the room is drawn changes that number, and every
  material is built again on the spot.
- **Shaders for a buffer are not shaders for the screen.** The post stack draws the scene into a
  buffer, which changes the program's key (no tone mapping, linear output). Asking for the build
  without a buffer bound builds the wrong set.
- **The ambient-occlusion pass adds a pass the first time it sees anything see-through**, and that
  pass's first use landed behind the queue of everything else: one 3 to 4 second freeze by itself.
- **The quality probe judged the load.** It timed frames from three seconds after mount, while
  files were still landing, read the stalls as a slow machine and dropped the table to fast mode
  (no shadows, no depth of field) on machines that run it at 50 fps.
- **The rest pose.** In fast mode a still figure's mixer runs for 1.5 seconds after a clip starts
  and then rests. That was 1.5 seconds on the clock: a page busy unpacking the next model drew no
  frames in that time, and the figure was left as its file has it.

---

## Decision Log
| Decision | Why |
|---|---|
| Hold new things back by taking them off every layer, not with `visible` | `visible` is set by the components; nothing else in the engine uses layers |
| Two cases in `Warmer`: new things join a moving picture; a new light stops the picture | A new light changes the shaders of what is already drawn, and the only way to swap those without a freeze is to stop drawing until they are ready. Stopping for everything would freeze the table each time a figure streams in |
| Stop drawing through r3f's `internal.active`, not the `frameloop` prop | The canvas re-applies its `frameloop` prop on every render of the page, and changing it resets the scene clock |
| Keep the canvas across floors and key the scene on the map | What the graphics card already holds (figures, shaders, textures) survives the change |
| Cache the ground plan per map object in a `WeakMap` | The map object is stable for a sitting and is dropped with it; no eviction to write |
| Figures repacked outside the repo, not in it | They are private table assets; the pack tool's defaults are unchanged |

---

## Validation
Cold browser profile, GTX 1080, development build, the same four full-size figures before and after:

| | Before | After |
|---|---|---|
| First open, until the scene is up | 66 s (page frozen for 59) | 21 s (frozen for 14, in pieces) |
| To the second floor | 14 s | 7 s |
| To the third floor | 22 s | 6.5 s |
| Back to the first | 7 s | 3 s |
| Time blocked on shader builds, first open | 34 s | 2.5 s |

Production build with the repacked figures: 15 s first open on a cold profile, 10 s on a second
visit (the browser keeps built shaders), floor changes about 3 s.

`tsc`, `eslint` on the touched paths and `npm run build` pass. No Python changed.

---

## Rollback
Revert the commit. Nothing is stored.

---

## Known limits
- A light going away is not caught: the shaders are rebuilt on the spot, as before.
- The first open still spends several seconds of the page's own time building the scene
  (grass placement, leaf textures, fitting each figure's clips). It is under the curtain.
- Some materials are still re-keyed during ordinary drawing (about 7% of a frame's script time in
  the profile). Not looked into here.
