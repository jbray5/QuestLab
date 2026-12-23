# Plan 00151 — The immersive table on the WebGPU renderer

## Status
[ ] Not started  [x] In progress  [ ] Blocked  [ ] Complete

**Paused after step 1 (2026-12-23)** while a native-engine build of the same scene is tried for
comparison. The WebGL table remains the default either way.

**Started:** 2026-12-23
**Last updated:** 2026-12-23
**Implemented by:** Claude
**Branch:** `feat/webgpu`, cut from `main` at `7fc16c0`.

---

## Purpose
The immersive table draws with three's WebGL renderer. The lighting it is missing (light that
bounces, anti-aliasing that holds leaves and thin rails still, more lamps that throw shadows) is
built for three's WebGPU renderer and its node materials, not for the WebGL one. This plan moves
the table across, one step at a time, with the WebGL table left as the default until the new one
is at least its equal in picture and frame rate.

Frontend only: no schema, no API, no new packages (`three` 0.185 already ships the renderer, the
node library and the passes).

---

## How it is switched
`?gpu=1` on the table's address asks for the WebGPU renderer. Without it nothing changes: the
WebGL table does not load the node library at all.

For measuring: `?gpuoff=gi,aa,bloom,grade` leaves passes out, `?gpushow=bounce|open|surface|facing`
shows one buffer alone, `?gpuscale=0.67` draws the scene smaller and lets the anti-aliasing pass
enlarge it, `?gpugi=` sets the strength of the bounce.

---

## Progress
Step 1, the same table on the new renderer (this commit):
- [x] `?gpu=1`: the canvas is given a `WebGPURenderer`, fetched on demand
- [x] `gpu/nodes.ts`: every shader patch has a node twin (stepping aside for the camera, moss, wind,
      light through a leaf, grass lit from above, indoor shade, the forest floor's blend of grass and
      earth, falling leaves), and the two materials that were shader text throughout (sky, flame)
      have node materials
- [x] `gpu/GpuPost.tsx`: bounce light and contact shade (SSGI), temporal anti-aliasing, bloom, and
      the grade (colour, contrast, corners) in place of `Post`
- [x] See-through things (lamp glows, shafts of light, motes) kept out of the surface buffers
- [x] three's per-frame re-keying of every shadow caster stopped (see Surprises)
- [x] Docs: immersive guide, codemap

Still to do, in order:
- [x] Light balance, first part: the leaves' shadow landed at full strength where on WebGL it only
      mottles the ground. It is thinned to match (`thinShadow`, a scatter kept in the sun's picture)
- [ ] Light balance, the rest: still a little darker than WebGL overall (contact shade, corners)
- [ ] Bounce light worked out when a floor loads and kept, not every frame: the scene is still,
      so the per-frame pass is paying for something that does not change
- [ ] Depth of field when a figure is framed, the tilt-shift when nobody is, and the film grain
- [ ] Frame rate: fewer separate things drawn (static scenery merged; a figure is about 40 draws)
- [ ] A warm-up of its own (`compileAsync`), and the curtain's shader count
- [ ] `[Buffer] used in submit while destroyed`, reported twice per load in a development build
- [ ] The other two floors, the dungeon scenes (`Scene.tsx`, torches, fog of war) and fast mode
- [ ] Lamps that throw shadows; reflections on wet and polished things
- [ ] Make it the default, keep WebGL as the fallback where WebGPU is missing

---

## Surprises and Discoveries
- **A node set on a stock material rides across.** The WebGPU renderer makes each stock material's
  node twin by copying every property. So `colorNode`, `positionNode`, `maskNode` and the rest can
  be set on the `MeshStandardMaterial` the scene already builds, and one material serves both
  renderers. No scene component had to change beyond the two that were raw shader text.
- **The WebGL table has never been tone mapped.** The canvas asks for AgX, but three applies tone
  mapping only when drawing to the screen, and the post stack draws to a buffer. The look everyone
  has seen is linear light, clipped, then graded. The WebGPU pipeline does apply it, so it is
  turned off there to match.
- **The grade is judged on the screen's curve.** The WebGL stack hands its colour and contrast
  passes screen-encoded values. Done in linear light the same numbers crush the picture to black.
- **The bounce pass answers with two pictures.** In this three, `ssgi()` itself is how open each
  point is (one channel), and the light arriving is `getGINode()`. Read as one four-channel picture
  it paints the scene red.
- **A glow stamps its outline into the bounce.** Buffers beyond colour are written without
  blending by default, so an additive sprite overwrote the surface colour and facing under it and
  the lamps drew as flat discs. See-through materials now write nothing there, blended in.
- **Every shadow caster was re-keyed every frame.** One shadow material stands in for all casters,
  and three hands it each caster's cut-out threshold through a setter that counts a material
  change whenever a cut-out leaf follows solid wood. With leaves and timber alternating, every
  caster re-derived its key (a walk over every material property) each frame: 15% of the frame.
- **The WebGL patches cost the WebGPU renderer too.** It keys a material on everything it
  carries, including the text of an `onBeforeCompile` it will never run. The patches are skipped
  once the twins are in.
- **`tsc -p .` checks nothing here.** The root config only points at the two real ones. Use
  `tsc -b`, as the build does.

---

## Decision Log
| Decision | Why |
|---|---|
| A switch on the address, WebGL the default | The table is in use; the new renderer has to earn the default |
| Twins registered in a module of their own, looked up through `twins` in `grove/shader.ts` | The scene components stay renderer-blind, and the WebGL bundle does not carry the node library |
| `wind()` takes a named kind of card, not a string of GLSL | Each renderer needs its own expression for "how free is this vertex" |
| The see-through window is a `maskNode`, with `maskShadowNode` always true | Three multiplies a `colorNode`'s alpha into the shadow pass; the window belongs to the camera only |
| Tame the shadow material's setter in place | The cause is inside three; the alternative is a patched copy of the library |
| Indoor shade through the occlusion node | It scales the same two terms the WebGL patch scales: light arriving from all round, diffuse and specular |

---

## Validation
Development build, headless Chrome with WebGPU on, GTX 1080, 1600×900, the main floor with four
figures. Frames a second:

| | fps |
|---|---|
| WebGL table (today's default, full post stack) | 66 |
| WebGPU, no passes | 44 |
| WebGPU, anti-aliasing + bloom + grade | 42 |
| WebGPU, all passes, full size | 25 |
| WebGPU, all passes, scene drawn at 0.67 | 37 |
| WebGPU, all passes, scene drawn at 0.5 | 49 |

Before the shadow re-keying was stopped, "no passes" was 33 to 36 with the page's thread fully busy.

The WebGL table is unchanged: same picture, same rate, and its bundle does not include the node
library. `tsc -b`, `eslint` and `npm run build` pass. No Python changed.

---

## Rollback
Revert the commit. Nothing is stored. Without `?gpu=1` none of the new code runs.

---

## Known limits
- Slower than WebGL today, before any pass is added: three's WebGPU renderer spends more of the
  page's thread per thing drawn, and this scene draws about 630.
- Moss reads the smooth face of a surface, not its bumped normal: a node material settles its
  colour before its normal map.
- Wind pushes in the mesh's space, not each card's own, and each card takes its beat from its
  number, not its place. The motion is the same kind; card for card it is not the same.
- `toneMapped={false}` means nothing once the whole picture is graded in one pass.
