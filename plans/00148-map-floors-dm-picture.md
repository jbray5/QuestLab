# Plan 00148 — Battle maps: floors, a DM-only picture, and a grid drawn into the art

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-22
**Last updated:** 2026-12-22
**Implemented by:** Claude
**Branch:** `feat/map-floors`, cut from `main` at `34f554e`. Justin merges.

---

## Purpose
Three things a DM's own scanned or hand-drawn maps need, asked for by Justin for his table:

1. **Floors.** A place with an upstairs or a cellar is several pictures. The DM switches floor and every player screen follows. A token stands on one floor. A floor can stay **hidden**: the DM can open it alone, and no player response says it exists until the DM reveals it.
2. **A DM-only picture.** A second copy of a map with the DM's numbers and notes on it, shown on the DM's screen only.
3. **A grid that is already drawn.** A scanned map's lines are hand-drawn and never quite regular, so no overlay sits on them. The map says "the grid is drawn" and no screen draws lines over it; the square size still sets how big a token stands.

The same change makes the DM's live pane mostly map, and lets the DM and each remote player zoom and pan their own view.

The map this was built for is private table art. It is loaded by a script outside the repo and is not in it.

---

## Progress
- [x] Domain + migration 0070: `dm_image_url`, `grid_drawn`, `board_id`, `floor_order`, `floor_name`, `floor_hidden` on `battle_maps`; `Token.floor`; `TableMap.grid_drawn`
- [x] Repo: `list_floors`, `count_showing_map`
- [x] Services: boards and floors in `battle_map_service`; the projection and the table PATCH in `table_service`; a player's own move in `player_service`
- [x] API: 409 for a floor change that would pull a map out from under a table
- [x] Frontend: `lib/floors.ts`; live pane (floor rail on the map, picture switch, scenes menu); `MapCanvas` zoom and pan; map editor panels; HUD Maps tab and library list a board once; Table console and 3D board show the active floor
- [x] Tests: 26 service tests
- [x] Local walk (below)
- [x] Docs: data dictionary, SECURITY, ARCHITECTURE (invariant 12)
- [x] Full gate

---

## Surprises and Discoveries
- The first version of the feature needed no new renderer: a floor is a battle map, so fog areas, the grid, video maps and the 3D views all work per floor with no change.
- `commitTokens` saved this render's copy of the tokens, which lags the last drag move by a frame. A fast drag landed a few pixels short. It now saves from the query cache, and the live pane passes the release point.
- The 2D board has no snap to grid, only the 3D board does. That suits a hand-drawn grid, so it stays.
- The dev proxy sends `/uploads` to port 8000. Running the API on another port needs absolute upload URLs in the local rows (local data only).
- `SessionHud` logs a React warning about `padding`/`paddingBottom` when the party column narrows. It predates this plan and is not fixed here.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-22 | What a floor is | A JSON list of floors inside one map row; a floor is its own `battle_maps` row | Its own row | The table's active map is then the active floor, so every player surface follows with no change, and the projection can only leak what it is built from |
| 2026-12-22 | How a floor stays secret | A flag the client filters on; never build it into a player response | Never build it | Players read the network tab. A hidden floor is refused as active map and skipped by the projection, so there is nothing to filter |
| 2026-12-22 | Looking at a hidden floor | Move the table there with a blackout; a local "peek" | Local peek | The table never points at a floor players may not see |
| 2026-12-22 | Reveal | Reveal and go there; reveal only | Reveal only | Two steps the DM controls. The table moves when the DM takes it there |
| 2026-12-22 | DM picture | A separate asset table; a column on the map | A column | One picture per floor, same size, swapped in on the DM's screen. It lives where every upload lives, at an unguessable URL no player response contains |
| 2026-12-22 | Irregular grid | Per-axis size and offset; hide the overlay | Hide the overlay | A hand-drawn grid drifts across the page; no affine grid fits it. Token size comes from `grid_size` as before |
| 2026-12-22 | Zoom | Shared view the DM drives; each window's own | Each window's own | A player zooming in must not move anyone else's map. Nothing is sent |
| 2026-12-22 | Tokens with no floor | Hide them; show them everywhere | Everywhere | Every token made before this plan has no floor. Arriving at a board stamps them |

---

## Context and Orientation

### Files touched
- `domain/battle_map.py`, `domain/table_state.py`, `alembic/versions/0070_map_floors_dm_picture.py`, `db/base.py`
- `db/repos/battle_map_repo.py`, `db/repos/table_state_repo.py`
- `services/battle_map_service.py`, `services/table_service.py`, `services/player_service.py`, `api/routers/battle_maps.py`
- `frontend/src/lib/floors.ts`, `frontend/src/api/types.ts`
- `frontend/src/components/table/{LiveBoardPane,MapCanvas,MapBoardPanels,TableConsole,TokenStates}.tsx`, `useTableController.ts`
- `frontend/src/pages/{BattleMaps,SessionHud,BoardView,TableView,Table3DView}.tsx`
- `tests/test_services/test_plan148_floors.py`
- `docs/data_dictionary.md`, `docs/SECURITY.md`, `ARCHITECTURE.md`

### Architecture layers involved
Domain, repo, service, API, frontend. One additive migration.

### Key terms defined
- **Board:** a battle map plus every map whose `board_id` names it. The first one is the board's card in the library.
- **Floor:** one of those maps. `floor_name` is what the DM's list calls it.
- **Live floor:** the table's `active_map_id`. What players see.
- **Peek:** the DM's pane drawing another floor without moving the table.

---

## Concrete Steps
As listed in Progress.

---

## Validation
- `pytest -q tests/test_services/test_plan148_floors.py`: 26 pass. They cover: the projection never carries the DM picture, another floor, or a hidden floor's id, name, picture or tokens; a hidden floor can't be staged; the live floor can't be hidden; reveal; the shelf holds a board once; a player can't move a token that is on another floor.
- Locally (DuckDB, a board of one floor with a DM picture, then two more floors, one hidden, removed again afterwards):
  - Player window: the map is on screen in under 2 s. Wheel zoom, drag to pan, and dragging its own token one square moves it exactly `grid_size` pixels.
  - Every API response the player window received was searched for the DM picture's file, the other floors' ids and names, and `hidden`, `board_id`, `dm_`: none.
  - DM pane: a tap still pings after the zoom change; a token dragged two squares lands exactly two squares on; a token dropped on another floor's name goes there and leaves the players' projection; the dashed chip brings it back.
  - Switching to the DM picture changes no request and no player response.
  - Map editor: floors list, hide, reorder, add; the DM picture refuses a different size.

### To put it on the live site
1. Merge. The migration is additive; the previous build runs against the new columns.
2. Maps made before this plan are unchanged: no floors, the overlay grid as before.

---

## Rollback
Revert the merge commit and push. The six columns can stay: the older code ignores them. A map that was a floor then shows as an ordinary map in the library, and a floor that was hidden becomes stageable, so delete hidden floors (or keep this version) before reverting if that matters.

---

## Known limits
- Fog brush reveals belong to the session, not the floor: a circle revealed on one floor is at the same spot on the next. Named fog areas are per floor.
- A token added from the 3D board has no floor and shows on every floor until the DM sends it to one.
- The projection's tokens carry a `floor` key that is always null.
