# Plan 00158 — Scanned furniture on a built floor

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/scanned-props`, cut from `main` at `2415735`.

---

## Purpose
The furniture on a built floor (Plan 149) was turned from plain shapes: a barrel was a lathe and
three hoops in one colour. From the table's usual distance that reads as a toy. The older room
maps already stand photoscanned pieces (Plan 108), but fetch each from another site as it is
needed and draw each copy on its own.

The pieces a furnished floor is mostly made of are now scanned from real ones, hosted with the
app, and drawn once a kind.

## What was built
- **`tools/props/pack_props.py`**: fetches a Poly Haven model (CC0) at 1k and packs it as one
  `.glb` with `gltf-transform` (already in `tools/figures`): meshopt geometry, WebP textures,
  fewer triangles where the scan has more than the table can show. Six models, 2.0 MB in all,
  each under the 500 KB limit for an added file.
- **`frontend/public/engine/models/`**: `wine_barrel_01`, `wooden_crate_01`, `treasure_chest`,
  `wooden_stool_02`, `round_wooden_table_01`, `WoodenTable_01`.
- **`engine/grove/Dressing.tsx`**: a piece is now either a plain shape or a `Scan` (a model's
  name and where it stands, in the piece's own metres). `barrel`, `crate`, `chest`, `stool`,
  `roundTable`, `longTable` and `bench` return scans, stretched to the sizes the rest of the
  file is written to (a table's top is still at 0.76, so what stands on it still does). `Scans`
  draws each model as one instanced mesh a floor. Two pale models are tinted toward the floor
  they stand on.

Everything else on a floor (ovens, racks, bedrolls, shelves and what is on them) is still
turned from plain shapes: nothing CC0 fits them yet.

## Layers
- **frontend** `engine/grove/Dressing.tsx`; **assets** `frontend/public/engine/models/*.glb`;
  **tools** `tools/props/pack_props.py`.

No new packages (the packer uses what `tools/figures` already installs), no schema change,
nothing new in any projection.

## Measured
Headless Chrome, 1600 x 900, full quality, development build. Frames a second, before and after
on the same machine: great tree hall 76 and 71, great tree low at dusk 54 and 54, upper floor
118 and 116.

## Not done
- **Not checked on the WebGPU table** (`?gpu=1`).
- The room maps of Plan 108 still fetch their models from Poly Haven's own site.
- A crate is a long box in the scan and a cube in the old shape, so a crate now runs a little
  longer than the place written for it. Nothing was seen to collide; nothing checks.

## Decision log
- 2026-12-25: hosted with the app, not fetched from Poly Haven at run time: a table should not
  wait on, or fail with, a third site.
- 2026-12-25: instanced a floor, not across the whole map: simpler, and the frame rate held.
