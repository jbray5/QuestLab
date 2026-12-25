# Plan 00157 — Film curve, light in the air, and shadows drawn once

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/film-light`, cut from `main` at `8c96d95`.

---

## Purpose
A first pass at the picture itself, with no new art: what the renderer does with the scenes it
already has.

Three things were wrong in every scene.

1. **Brights were cut off flat.** The frame is worked in light (a half-float buffer), so a lamp
   is several times brighter than full white. Nothing folded that over on the way to the
   screen: the renderer's own tone mapping does not run under the post stack. A lantern was a
   patch of one yellow and an open sky a sheet of white with grain on it.
2. **Sunlight was only ever seen where it landed.** Under leaves the light should be seen
   in the air before it lands.
3. **Every shadow map was drawn three times a frame, and left empty.** The ambient-occlusion
   pass draws the see-through things again, twice, and three redid each shadow map for each of
   those draws with only the see-through things in it. The scene's own shadows were right (they
   are read during the first draw), but the map left behind was blank, and a 4096 map was
   cleared and blurred three times for one use.

## What was built
- **`engine/Film.tsx`**: the film curve. Below 0.76 of full white nothing changes at all; above
  it the brightest channel eases toward white and the colour pales as it goes. It is the
  shoulder of the Khronos neutral curve without its toe. The stock curves were tried first
  (AgX, ACES, neutral): the filmic two grey a bright sky, and all three take something off the
  dark values, which dimmed the night maps.
- **`engine/Shafts.tsx`**: light in the air. One pass over the finished frame: for each pixel,
  22 steps from the camera to what the pixel shows, each asking the sun's shadow map whether
  that point of air is lit. Each pixel starts a different fraction of a step in, so the steps do
  not band. The air thins with height and glows most looking toward the light. On for a scene
  that runs the day on the dial and has leaves overhead (`canopy`, `woods` or `trees`); off in
  fast mode.
- **`ShadowsOnce` in `engine/Post.tsx`**: shadow maps are asked for once a frame, by the
  frame's first draw. `shadowHold` in `engine/warming.ts` lets the warm-up (Plan 150) keep
  holding them while shaders build.
- The grain is lighter (0.18 to 0.08): on a sky that now has colour it read as dirt.

## Layers
- **frontend** only: `engine/Post.tsx`, `engine/Film.tsx`, `engine/Shafts.tsx`,
  `engine/warming.ts`, `engine/Warmer.tsx`, `engine/EngineTable.tsx`.

No new packages, no schema change, nothing new in any projection.

## Measured
Headless Chrome, 1600 x 900, full quality, the development build, the same machine before and
after. Frames a second:

| Scene and view | Before | After |
|---|---|---|
| Great tree, hall | 67 | 76 |
| Great tree, low, dusk | 45 | 54 |
| Open country, low | 75 | 91 |
| Open country, bank | 77 | 96 |
| Upper floor, low | 96 | 118 |
| Rock map, room | 131 | 144 |

The after column includes the new pass. Dark scenes were compared by mean screen value to
check they did not get darker (20.2 before, 21.4 after on the darkest).

## Not done
- **Not checked on the WebGPU table** (`?gpu=1`), which has its own last passes.
- The dots where scenery steps aside for the camera are unchanged. Hiding them properly wants a
  picture built up over several frames, which this stack does not have.
- The torch-lit rooms take the film curve but have no light in the air: their one shadow is a
  soft key over the room, not a sun.

## Decision log
- 2026-12-25: own curve instead of a stock one, for the reason above.
- 2026-12-25: the lit air is kept low looking down (the common table view) so the floor keeps
  its contrast, and stronger looking toward the light.
