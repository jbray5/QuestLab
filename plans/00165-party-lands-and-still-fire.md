# Plan 00165 — The party lands where the floor is entered; a figure's fire burns without moving

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-29
**Last updated:** 2026-12-29
**Implemented by:** Claude
**Branch:** `feat/party-lands-flame-ripple`, cut from `main` at `4f0ec72`.

---

## Purpose
Two notes from the DM after an evening on the live table.

1. Taking the table to another floor of a board left every token where it stood, so after each
   floor change he dragged the party over by hand. The players' own floor button (Plan 149) already
   stood the party at the floor's landing; the DM's did not.
2. A figure that holds fire had the fire sway on two bones. A sculpted flame that bends reads as
   rubber. He asked for the shape to stay still and the colour to move.

## What was built

### The DM takes the party to a floor
- `services/table_service.py` — `take_party_to_floor(db, session_id, dm_email, floor_id)`. The
  floor becomes the map on the table, and every character's token that stood on the floor being
  left stands round the new floor's `scene.landing` (the middle when a floor has none), a square
  apart. Tokens that walk with the party (`custom`) come too. Monsters, lights and anything with a
  `stage` stay where they are. Allowed during a fight: the map is the DM's to change. A floor that
  is still closed to the players is refused, as it is for any other way of putting it on the table.
  The standing-at-the-landing part is shared with `party_to_floor` (`_stand_at_landing`), which
  now also leaves a staged character token alone.
- `api/routers/table.py` — `POST /sessions/{id}/table/floor` `{floor_id}`, DM only, returns the
  table state.
- `frontend/src/lib/floors.ts` — `partyTogether`: every character's token on this board stands on
  the floor the table is on.
- `frontend/src/components/table/useTableController.ts` — `takePartyTo`, `together`.
- `frontend/src/components/table/LiveBoardPane.tsx` — tapping a floor's name takes the party there
  when they stand together; when they are split it moves only the table, as before, and the
  tooltip says which. Looking at a floor the table is not on, the bar offers **Take the party
  here** and, beside it, **Show this floor only**.

`PATCH /sessions/{id}/table` with `active_map_id` is unchanged: scripts and saved scenes that move
only the table keep doing so.

### Fire that keeps its shape
- `frontend/src/engine/figureModel.ts` — `burn`: a figure material named `*_flame` gets a shader
  patch. Bands of heat climb through the flame in world space, bent by two slower waves; the colour
  runs from a deeper shade of the material's own colour to a pale heart, hottest where the eye
  looks into the fire and deepest at its turning edge. No bones, no clip, no extra draw.
  Time comes from the material's own `onBeforeRender`, so it runs on any map, with or without scene
  data. Under the WebGPU renderer `patch` is a no-op and the flame is its plain colour.

## Limits
- The landing is one point a floor; a floor with two ways in still has one place to arrive.
- A `custom` token that happens to stand on the floor being left goes with the party. A token that
  should stay can be set up ahead (held), or be a monster.
- The heat bands are world-space, so they slide through a flame as its figure is moved.

## Checks
- `tests/test_api/test_plan165_dm_party_floor.py` (7 tests): landing places, company comes, monster
  and light stay, a held token stays, a character already on the other floor is not moved, works
  during a fight, same floor is a no-op, closed and foreign floors refused, other DMs refused.
- `tests/test_api/test_plan149_floor_walk.py` still passes.
- Local 3D table: the party and their companion arrive together inside the lower floor's room; the
  fire on two figures ripples with its outline still; no page errors.

## Decision Log
| Date | Decision | Why |
|---|---|---|
| 2026-12-29 | A floor name moves the party only when they stand together | A split party means the DM is switching views between groups; pulling one group to the other would be wrong more often than right. |
| 2026-12-29 | Keep a table-only way | Showing the players a floor nobody has walked onto is still a thing a DM does. |
| 2026-12-29 | Colour in the shader, not in the file | A glTF clip can move bones and morphs, not colour, in the loaders we use; a patch keyed on the material's name needs nothing from the file but that name. |

## Surprises
- None.
