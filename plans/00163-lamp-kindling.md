# Plan 00163 — A lamp in a ring of stones catches with a show

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-27
**Last updated:** 2026-12-27
**Implemented by:** Claude
**Branch:** `feat/lamp-kindling`, cut from `main` at `a47ed7a`.

---

## Purpose
Plan 160 gave the DM a lamp that stays dark until he lights it. At his table the lamp stands
inside a ring of stones, and he asked for the lighting itself to be a moment: light running from
stone to stone, then all of it going in to the lamp, and the lamp coming on as it arrives.

## What was built
3D view only, front end only. No new data, no new control: the DM lights the lamp exactly as
before, and the players' view follows it exactly as before.

- `engine/grove/kindle.ts` — the one clock both halves read, and the beats (about 2.3 s round
  the stones, 1 s in to the lamp, then a flare). It starts only when a map's lamp is seen to go
  from dark to lit. A lamp found already burning (a late arrival, a floor come back to, a change
  of colour) is just burning.
- `engine/grove/Kindling.tsx` — the light itself: jagged runs of bright points with a thread down
  the middle, in the colours the DM chose, stone to stone and then stone to lamp. Not drawn when not
  playing. Its one point light is mounted at zero from the start, so starting the show never
  rebuilds a shader.
- `engine/grove/Dressing.tsx` — the `ring` layout hands on where each stone's tip is.
- `engine/grove/Lamps.tsx` — an unlit lamp inside a ring waits for the light to reach it, then
  catches quickly with a flare that settles to the usual light.

## Limits
- The flat 2D picture does not show a lamp's light at all, so it does not show this either.
- A lamp that is not inside a `ring` layout lights as before.

## Checks
- `tsc -b`, eslint on `src/engine`, `npm run build`.
- Local run against a scene with a ring and an unlit lamp: frames taken every 450 ms through the
  lighting in both of the DM's colour choices; frame rate unchanged afterwards.
