# Plan 00155 — A low, wide figure is fitted to its base

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-24
**Last updated:** 2026-12-24
**Implemented by:** Claude
**Branch:** `fix/figure-footprint`, cut from `main` at `af0320b`.

---

## Purpose
The immersive table stands a figure at the height its size category gives it (`fitFigure`). That
is right for anything upright. A creature that is much wider than it is tall (a crab, a lizard)
scaled until its low back reached the category's height, so a Large one covered a dozen squares.

`figureScale` keeps the height rule and adds one case: a model whose span across the floor is more
than 1.4 times its height is held to the base it stands on (the token's size in squares, with a
little overhang for legs). Upright figures, rigged or not, measure narrower than that and are
untouched. `Walker` passes its token size; the label follows the fitted height.

Frontend only. No migration, no new packages, nothing new in the projection.

---

## Progress
- [x] `figureScale`, `fitFigure(…, baseUnits)`, `useFigure(…, baseUnits)`; `Walker` passes `size`
- [x] Checked on a local table: a wide Large figure stands on its 2 x 2 base; party and upright
      monster figures are the size they were
- [x] Docs: codemap

---

## Decision log
| Date | Decision | Why |
|---|---|---|
| 2026-12-24 | Decide by the model's own proportions, not a field on the stat block | No schema, nothing for a DM to set, and a wrong guess only ever makes a figure smaller |
| 2026-12-24 | Threshold 1.4, overhang 1.2 | A rigged figure in its rest pose (arms out) measures about 1.0, so it never trips; legs past the rim of the base read as natural |
