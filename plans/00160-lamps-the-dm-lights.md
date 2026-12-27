# Plan 00160 — Lamps the DM lights, and lamps that throw shadows

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/lamp-beams`, cut from `main` at `7ac9858`.

---

## Purpose
Two things about the lamps of a built scene (Plan 149).

1. A lamp never threw a shadow. A large lamp standing in the middle of a room lit the floor in
   a flat pool; a native renderer given the same scene drew the lamp's frame and the things
   round it as long shadows across the floor, and that was the better picture.
2. A lamp was always lit, in the colours the scene gave it. A DM asked for one that is dark
   when the party arrives and that they light themselves, in a colour they choose at that
   moment. Because a scene is sent to players whole, the colours cannot be in the scene.

## What was built
- **Shadows from a great lamp** (`engine/grove/Lamps.tsx`): a lamp of `scale` 1.5 or more under
  a roof gets a second light, a wide spot aimed at the floor, that casts shadows. three's VSM
  shadow maps are refused for point lights ("not supported for PointLights"), and the table's
  shadow type is VSM, so a point light cannot do it. The spot carries twice the lamp's
  strength onto the floor; the point lights still light the walls. Off in fast mode.
- **A lamp that starts dark**: `SceneLamp.unlit` (`domain/map_scene.py`, read by
  `engine/sceneData.ts`). Such a lamp has no light, halo, flame or lit glass until the table
  says otherwise, then comes up over about two seconds, and turns smoothly from one colour to
  another if the DM changes it.
- **The light is table state**: `table_states.lamp_glow` (migration `0073`, and the startup
  column guard in `db/base.py`), an object of battle map id to `LampGlow` (`colour`, optional
  `second`, `bright`). `TableStateUpdate.lamp_glow` lights (or with null, puts out) the lamps
  of the map on the table; `services/table_service.py` keeps every other map's entry. The
  DM's read returns the whole object. The players' projection carries only the showing map's
  entry, null until lit.
- **The DM's control** (`components/table/LampLighter.tsx`): a row of dots next to the darkness
  dial on the HUD's Live tab and the table console, shown only when the map the players see
  has an unlit lamp. One dark dot, five lights. The list is the same for every map.
- **The engine reads it** from `grove.lit` (`engine/grove/shader.ts`), set by `EngineTable`
  from the projection.

## Layers
- **domain** `table_state.py` (`LampGlow`, the column, the update and both reads),
  `map_scene.py` (`unlit`).
- **services** `table_service.py`. Authorisation is the existing owner check on
  `update_table_state`.
- **db** `alembic/versions/0073_table_lamp_glow.py`, `db/base.py`.
- **frontend** `api/types.ts`, `components/table/` (`LampLighter.tsx`, `useTableController.ts`,
  `LiveBoardPane.tsx`, `TableConsole.tsx`), `engine/` (`EngineTable.tsx`, `maps.ts`,
  `sceneData.ts`, `grove/Lamps.tsx`, `grove/shader.ts`).
- **tests** `tests/test_services/test_plan160_lamp_glow.py`.

No new packages. One additive, nullable column.

## What a player can find
- Before the lamp is lit: `lamp_glow` is null in the projection, and the scene says only that
  the lamp is `unlit`. Checked on a local table: none of the offered colours is in the
  projection.
- The app's script holds the list of five lights for every table. It says nothing about which
  a given table will use, or whether it will use any.
- After it is lit: the colours in use, which is what the screen shows.

## Measured
Headless Chrome, 1600 x 900, full quality, development build: the under-ground floor of the
test scene held 144 frames a second with the shadow-casting light on.

## Not done
- **No light in the air from the lamp.** The floor shows the shadows; the haze does not.
  `engine/Shafts.tsx` reads a sun's shadow map and could be taught a spot's.
- **Not on the WebGPU table** (`?gpu=1`): untested there.
- **The 2D board does not change** when the lamp is lit: a flat picture is one picture.
- One light a map: every unlit lamp on a map takes the same colours.
- No custom colour picker; five fixed lights.

## Decision log
- 2026-12-25: table state, not scene data, so that nothing of the choice exists before the DM
  makes it.
- 2026-12-25: keyed by map, so a lamp lit on one floor is still lit when the table comes back.
- 2026-12-25: a fixed list for every map, not a per-map list: a per-map list would have to
  live somewhere a player's client could read.
