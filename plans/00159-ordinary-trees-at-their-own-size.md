# Plan 00159 — Ordinary trees at their own size

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/pass-trees`, cut from `main` at `9d0329a`.

---

## Purpose
The trees that stand on a map of open country (Plan 152) borrow the bark and the leaves made for
a trunk rooms wide (Plan 149). On a trunk two feet through, that bark went round once or twice:
its plates came out as wide as a door and read as smears. The leaves were sixteen sprays a tree,
each longer than a figure is tall. Every trunk stood dead straight.

## What was built
- **`engine/grove/Tree.tsx`**: `trunkGeometry` takes how tall one tile of bark runs. `Standing`
  wraps the bark about seven times for each square of a trunk's radius (twice at least) and sets
  the tile's height to match, so a plate is the width of a hand. Each tree leans up to two
  degrees, in its own direction. The moss on these trunks is thinner (0.5 to 0.2): at the new
  bark size the old amount covered the plates.
- **`engine/grove/Canopy.tsx`**: forty sprays a tree (fourteen in fast mode) in place of sixteen
  (eight), each about two thirds the size, placed in a crown that is widest a little over half
  its height and draws in above and below.

## Layers
- **frontend** `engine/grove/Tree.tsx`, `engine/grove/Canopy.tsx`.

No new packages, no schema change, nothing new in any projection. A scene's `trees` are read as
before.

## Measured
Headless Chrome, 1600 x 900, full quality, development build. Frames a second, before and after
on the same machine: open country low 91 and 91, from the bank 96 and 95, great tree low at dusk
54 and 52.

## Not done
- **Not checked on the WebGPU table** (`?gpu=1`).
- A trunk is still a plain tapered column with a few boughs: no roots flaring at the foot, no
  second kind of tree.
- The leaves are still one sheet of one kind of leaf.

## Decision log
- 2026-12-25: more, smaller sprays and not a new leaf picture: the sheet is good close up, it
  was only drawn too large. Forty a tree cost no frames that could be measured.
