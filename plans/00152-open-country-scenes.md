# Plan 00152 — Open country on the immersive table: land, roads, trees, rocks, fences

## Status
[ ] Not started  [x] In progress  [ ] Blocked  [ ] Complete

**Started:** 2026-12-24
**Last updated:** 2026-12-24
**Implemented by:** Claude
**Branch:** `feat/open-country`, cut from `main` at `a31e14c`.

---

## Purpose
Plan 149 lets a battle map carry a scene: raised floors, bridges, a great trunk, leaves overhead.
That is enough for a place built in and round one tree. It is not enough for a map of open
country, where the picture shows a road, banks that rise and fall, trees standing on the map,
boulders and a fence. With today's parts such a map is either a flat picture on a table or a
generic patch of grass.

This plan adds five scene parts so an outdoor map can be traced the same way an indoor one is,
and has the ground, the plants and the figures follow the lie of the land.

No migration: the scene is already JSON on the `battle_maps` row (migration 0071). No new
packages. The models are Poly Haven CC0 scans the table already loads from their CDN.

---

## What a scene can now say
All positions are fractions of the picture; sizes are in grid squares, as before.

| Part | Says | Limits |
|---|---|---|
| `rises` | an outline, how far it stands above (or below) the plain ground, how wide its slope is | 24 |
| `tracks` | a centre line and a width: a road | 6 |
| `trees` | a point, a trunk radius and a height | 80 |
| `rocks` | a point and half its width | 60 |
| `fences` | a line of posts and their height | 12 |

Like every scene part these ride the player-visible projection, so they may only describe what
the picture already shows.

---

## How it is built
- **The lie of the land** is one function, `landAt` in `engine/maps.ts`. Each rise contributes its
  height inside its outline and falls away across its slope; the highest rise and the deepest
  hollow at a point add. It is sampled once into a grid per map, so it can be asked for every
  blade of grass. Past the picture's edge it settles back to the plain.
- `groundAt` starts from `landAt`, so everything that already asks where the floor is (figures,
  lamps, props, the camera's look point) follows the land without change.
- **The forest floor** (`grove/ForestFloor.tsx`) is cut fine and lifted to the land when a map has
  rises. Its mask gains a fourth channel, a road: pale packed earth with two darker ruts. Steep
  faces are bare earth, a little paler than the earth under trees.
- **Grass and plants** (`grove/Undergrowth.tsx`) stand on the land, keep off roads and rocks, and
  a few ferns grow at each tree's foot.
- **Standing trees** (`grove/Tree.tsx`) are a lighter cut of the great trunk with three to five
  boughs, all merged into one draw. One in the camera's way is cut to a low stump. Each is in leaf
  (`grove/Canopy.tsx`): sprays from its lowest bough up, on the canopy's own two draws.
- **Rocks and fences** are `grove/Wild.tsx`. A rock is a Poly Haven scan sized to the width the
  scene gives, bedded into the ground, greyed and mossed; at or past 0.9 squares it is cut from
  the boulder scan. A fence is a post per point with two crossed poles to the next.

---

## Progress
- [x] `domain/map_scene.py`: the five parts, validated and capped
- [x] `engine/maps.ts`: types, `landAt`, `groundAt` on top of it; `engine/sceneData.ts` reads them
- [x] Ground, grass, plants and lying limbs follow the land; roads in the ground mask
- [x] Standing trees in leaf; rocks; fences
- [x] Tests for the new parts' shape and limits
- [x] Docs: codemap
- [ ] The drawn grid and floor marks follow the land (they are laid flat today)
- [ ] The WebGPU twin of the ground shader reads the road channel
- [ ] Trunk shadows are long bars across open ground; leaves should break them up

---

## Surprises
- A trunk cut to head height by the see-through window shows its hollow inside from above, as a
  dark disc. Cutting standing trees almost to the ground reads better than a clean waist-high cut.
- Darkening steep faces made them read as shadows or water from above. Paling them toward the
  road's colour reads as bare earth from every angle.

---

## Decision log
| Date | Decision | Why |
|---|---|---|
| 2026-12-24 | Land is a sum of smooth-edged rises, not a painted height picture | A scene is traced by hand from a map; an outline and a height can be read off the picture, a height picture cannot |
| 2026-12-24 | `groundAt` includes the land | One place answers "how high is the floor here", so nothing else needed changing |
| 2026-12-24 | Roads live in the ground mask's alpha | The ground shader already samples the mask once per pixel; no new texture |
