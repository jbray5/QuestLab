# Plan 00164 — A place with daylight in a storybook's colours

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-28
**Last updated:** 2026-12-28
**Implemented by:** Claude
**Branch:** `feat/world-look`, cut from `main` at `3db4b77`.

---

## Purpose
The figures at the DM's table are now bright, flat-coloured miniatures, and the 3D places they stand
in were built to look photographed: scanned wood and stone, olive grass, a grey-green haze. He asked
for the places to match the figures: more colour, more of a storybook. This plan does that for any
map that has scene data and daylight, without adding a download, a setting or a field.

## What was built
3D view only, front end only. No new data: a scene that says nothing gets all of it, and a scene's
own `sky`, `sun`, `haze` and lamp colours still win.

- `engine/grove/daylight.ts` — the day's colours. A warm sun against a blue sky's fill, so lit and
  shaded differ in colour and not only brightness. Haze half the map's own colour and half a cool
  mint, and thinner by day (seen from above, haze lies over the whole floor). Evening goes rose and
  gold; night is deep blue. New value `stars`.
- `engine/grove/Light.tsx` — the sky dome draws stars at night (one cell in sixty, twinkling). The
  WebGPU twin of the dome is unchanged and has none.
- `engine/Post.tsx` — a `vivid` grade for a day-lit map with scene data: saturation 0.36, brightness
  0.02, contrast 0.13, corners falling off to 0.55. A map lit only by its lamps keeps the old grade,
  and so does the outline look.
- `engine/grove/Lamps.tsx` — a lamp the scene gives no colour takes its glass from a set of six
  (mostly warm, two cool), by its place in the list. Its panes and halo are that colour; its light
  is halfway back to plain lamplight. A lamp with its own colour, an unlit one and a silver one are
  untouched.
- `engine/grove/Blooms.tsx` (new) — wildflowers in drifts through the grass (four kinds, each drift
  mostly one), red-capped mushrooms with pale spots, and slender pale ones that glow: faintly by day,
  fully after sunset, with a pool of light on the ground under each crowd. Mushrooms stand at the feet
  of trees, great trunks, boulders and the outside of a great wall, clear of its doors. All of it is
  geometry made in the browser: about 20 triangles a flower, 134 a red cap. One draw call a kind.
- `engine/grove/Drift.tsx` (new) — one cloud of points over the map, moved in the vertex shader. By
  day pale pollen; as the light goes, one in three comes alight as a firefly in one of four colours.
  Indoors under a roof they glow at any hour. Put away while the outline look is on, and absent on the
  WebGPU renderer.
- `engine/Scene.tsx` — a scene's evening `fireflies` are now Drift's, so the stock ones are not
  added on top. (The stock ones drew a black square round each point under ambient occlusion.)
- `engine/grove/Undergrowth.tsx` — fresher grass tints.
- `engine/grove/shader.ts` — `grove.outline`, set by `Post` while the outline look is on.

### Second pass, same day: places the sky does not reach
The DM asked that the lamplit places and the ones roofed with rock get some of this too, in a smaller
measure. `maps.ts` has the test, `underground(map)`: `light: "torches"`, or a rock plan with a roof.

- `engine/grove/Blooms.tsx` — `DeepBlooms`: no flowers, and mostly the pale mushroom, in a few crowds
  along the foot of the wall. In a room of living wood that is round the inside of it, clear of doors
  and of the ways down into it; in rock it is a step out from the rock's edge, found by walking the
  rock plan (`rockAt`, new in `rockPlan.ts`). They glow at any hour, a little under a full night's
  glow, and the light on the ground under them is held low.
- `engine/grove/Drift.tsx` — now mounted for every map with scene data. Where the sky does not reach
  there are fewer points, none inside solid rock or outside the room, and two colours only (pale blue
  and warm white), so no mote is a colour a lamp there might later be lit in. A point is also held to
  a largest size on screen, everywhere: one against the lens was a blob.
- `engine/Post.tsx` — `vivid` is a number. 1 as before; an underground map with scene data gets 0.5,
  half of the way from the old grade.
- `engine/grove/daylight.ts` — a map that gives its own sky as night-black keeps it. The first pass
  mixed mint and blue into every sky, and a rock-roofed day map came out with a pale green edge.

## Limits
- Only maps with scene data. Day-lit ones get all of it; underground ones the smaller measure above.
  Lamps that carry their own colour are never touched.
- The flat 2D board is unchanged.
- Flowers and mushrooms are larger than life: a true flower is under a pixel from table height.
- Fast mode: fewer flowers and motes; everything else the same.

## Checks
- `tsc -b`, eslint on `src/engine`, `npm run build`.
- Local run, before and after, from above, low and at night, on an open-country scene and on a scene
  with a great trunk and a roofed room. No page errors.
- Frame rate, 14 s settle then 8 s measured, each part off and on: 77.4 to 77.9 in every case.
- A lamplit scene compared pixel for pixel before and after: mean difference under 1 of 255.
- The outline look and Fast mode viewed.
- Second pass: the two underground scenes before and after, from above and low; no page errors; both
  still at the display's 144. The outline look against `main`, side by side, and its frame rate: 75.2
  on `main`, 72.4 here.

## Decision Log
| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 12/28 | Where the flowers come from | scans, drawn cards, built geometry | built geometry | no download, no licence, reads at table distance, matches flat-coloured figures |
| 12/28 | How a lamp gets coloured glass | new scene field, by rule | by rule | no schema change; a scene's own colour still wins |
| 12/28 | Which maps | all, day-lit with scene data | day-lit with scene data | lamplit places were tuned as they are |
| 12/28 | Evening fireflies | keep stock ones too, hand over | hand over | the stock ones show a black square each |
| 12/28 | Underground places | leave alone, full measure, smaller measure | smaller measure | the DM's word; these places were tuned to be dim and should stay so |
| 12/28 | Colours of the motes underground | the four outdoors, two | two | a lamp there can be lit in colours that mean something at the table |

## Surprises and Discoveries
- Saturating the map's own haze colour turned a grey-green into lime and washed out the view from
  above. Mixing toward mint and thinning the haze by day fixed both.
- A frame-rate reading taken 11 s after load is still warming and reads up to 15% low. Settle 14 s.
- A point drawn with alpha 1 across its whole square shows that square under ambient occlusion: write
  the falloff to alpha too.
- "Lit by its lamps" is not the same as `light: "torches"`: a place roofed with rock can be a day map
  with a black sky. The first pass's rule (day-lit means open country) was wrong for it, and nobody had
  looked. Check every kind of scene, not the two the work was meant for.
