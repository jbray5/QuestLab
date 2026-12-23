# Plan 00149 — The immersive table: a scene that travels with the map, and moving on your turn

## Status
[ ] Not started  [x] In progress  [ ] Blocked  [ ] Complete

**Started:** 2026-12-22
**Last updated:** 2026-12-23
**Implemented by:** Claude
**Branch:** `feat/immersive-tree`, cut from `main` at `cc9543f`. Not merged: Justin looks first.

---

## Purpose
Two things Justin asked for, for his own table.

1. **A map can carry its own 3D scene.** Until now the immersive table only built the handful of maps that have a hand-written file in `frontend/src/engine/`. Any other map was its picture laid flat. Now a battle map row holds a small JSON scene (raised floors, ladders and bridges, a great tree, lanterns, a canopy), the table sends it with the picture, and the engine builds it. The first one is an outdoor place under a huge tree. Its scene is private table data, loaded by a script outside the repo.
2. **Each player moves their own figure, on their own turn.** From their phone (the flat map), from their own 3D window, or from the shared screen. While a fight is running a figure moves on its own turn and no other. Between fights a player moves their own figure freely.

The bar Justin set for the look: not a cartoon and not a plain 3D tabletop. TaleSpire is the reference. Photoscanned (CC0) ground, bark, planks and plants; light through leaves; warm lanterns against a cool night; miniatures on bases; a tilt-shift lens.

---

## Progress
- [x] Domain: `domain/map_scene.py` (`MapScene` and its parts); `scene` on `battle_maps` and on the projection's map
- [x] Migration 0071 (one nullable JSON column); DuckDB column list
- [x] Engine: scene reader, free placement, heights under figures (decks, ladders, bridges)
- [x] Engine: built forest floor from the picture's plan, grass, photoscanned plants and stones
- [x] Engine: timber floors, posts, rope, ladders, a living bridge; the great trunk, roots, far trees
- [x] Engine: canopy (sprays, hanging strands, moving dappled shade, light shafts, falling leaves)
- [x] Engine: lanterns; the day on the darkness dial (noon, gold, dusk, moonlight); fireflies at dusk; a sky
- [x] Engine: miniatures on bases; tilt-shift; `?look=<name>`; "Painted" switch; "Flat map" link
- [x] Turn rule in `player_service.move_own_token`; `POST /api/table/{session_id}/move` for the shared screen
- [x] Phone/flat map: the token only drags on your turn in a fight, and the panel says why
- [x] 3D table: "Move <name>" (M), then click the ground; `?pc=<key>` makes it a player's own window
- [x] Tests: 20 for scene data, 8 for the turn rule
- [x] Docs: immersive guide, data dictionary, SECURITY, ARCHITECTURE
- [x] Second pass: a map that is the inside of one tree. `hollow` (a roofed hall in the trunk, raised with `up`, cut open toward the camera, dark and lamp-lit), floors `grown` on boughs, hollow-branch bridges (`cover`), furnished rooms (`dress`), a curtain of fronds (`canopy.curtain`)
- [x] Floor walking: `TableMap.floors`, `table_service.party_to_floor`, `POST /play/{key}/table/floor`, `POST /table/{session_id}/floor`, the Floors list on the 3D table; 8 tests
- [x] Floors list on the flat (2D) player map
- [x] Third pass: a woven wall (`hollow.weave`), four more furnishings (`commons`, `quiet`, `circle`, `stones`), a lamp of two colours (`second`, `scale`), lamp-lit built maps with bare earth; 5 more scene tests
- [ ] Full gate (below)
- [ ] Justin's review of the look, the platform heights and the two questions in Known limits
- [ ] Arrival camera move (the scene field exists; the move is not built)

---

## Surprises and Discoveries
- A canvas `filter` per drawn leaf froze the page for half a minute once the strands had a thousand leaves. Four pre-shaded copies of the leaf sheet cost nothing after the first.
- The table's frame-rate probe starts counting three seconds after the first frame. A scene that is still loading photoscans at that point reads as a slow machine and drops to Fast, which has no shadows, so the first renders had no dappled light at all. Measured properly the full scene runs at 70 fps on the table's GTX 1080 (headless Chrome, 1600x900).
- With VSM shadows three.js draws anything that receives shadow into the shadow pass as well, so grass that is shaded by a platform also casts. It is one instanced draw; left as is.
- `MeshDepthMaterial` takes the same wind patch as the leaf material, so the light on the ground moves with the leaves.
- The local uploads folder's `.glb` files are 24-byte test stubs. The demo's stand-in figures are four of the table's own packed models that are already on the model store.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-22 | Where a scene lives | A file in the repo per map; JSON on the map row | The map row | The repo is public and a map's layout is the DM's. A row also means no deploy to change a height |
| 2026-12-22 | Who may read a scene | DM only; everyone at the table | Everyone | The player screens draw it. So it must say nothing the players' picture does not show; SECURITY says so, and the keys are plain shapes (`decks`, `spans`, `limbs`) |
| 2026-12-22 | Validation | Free-form JSON; a typed model | Typed, `extra="forbid"`, 48 KB cap | It is an external boundary. The client reads it defensively as well, so an older or newer scene can drop a part but cannot stop the table drawing |
| 2026-12-23 | The ground | The picture, lit; a built floor | Built, with the picture as an option | A flat scan under 3D things reads as a board game. The built floor reads the picture to decide where earth is bare and where things grow, so it is still that place. "Painted" stands the same scene on the picture |
| 2026-12-23 | Hiding scenery in the way | Transparent materials; a dithered window | Dithered window | No sorting problems, keeps shadows, and the frame's edges keep their leaves |
| 2026-12-23 | Darkness dial on these maps | Dim the sun; move the day on | Move the day on | Dimming gives a grey afternoon. Gold, dusk and moonlight with the lanterns coming up is the look that was asked for |
| 2026-12-23 | Moving outside a fight | Refuse; allow | Allow a player their own figure | "On their turn only" has no meaning without turns. Flagged for Justin |
| 2026-12-23 | The shared screen | Needs a player key; the table link moves whoever is up | The table link, narrowly | Justin asked for moving "from the shared computer". The link can move only the character whose turn it is, only in a running fight, clamped to the picture. It cannot move a foe, anyone between fights, or anyone off turn |
| 2026-12-23 | A map that is one tree | Platforms round a trunk; a wall round the map's edge; a hall inside the trunk with rooms on its boughs | The hall inside the trunk | The first two still read as a tree standing in the middle of something else. A room you look into, cut open, with boughs leaving through its doorways, reads as being inside it |
| 2026-12-23 | Seeing into a roofed room | A real roof that fades; no roof | No drawn roof: an unseen one that only casts shadow, and the near wall cut to a rim | The table has to be visible from any angle. The room is still dark, because the sun and most of the sky's light are kept out of it |
| 2026-12-23 | Who changes floors | DM only; any player, alone; any player, and the party follows | The party follows | One map is on the table for everyone, so a floor change is a change for everyone. Refused during a fight, and never to a hidden floor |
| 2026-12-23 | Indoor lights | A light per candle; one per room | One fire's light per room, plus its lamps | Every point light is paid for by every lit surface; the hall went from 45 to 55 fps |
| 2026-12-23 | A wall that is half open | Windows in a whole wall; a wall of separate stems | Stems | Windows still read as a closed room. Two families of stems leaning opposite ways, with leaves in the gaps, read as a place grown round a space |
| 2026-12-23 | A lamp-lit built map | A new `light` value; reuse `torches` | Reuse `torches` | It already means "lit by what is in the room". On a built map it now also means bare earth and nothing growing |
| 2026-12-23 | Pictures for floors that are only scenes | An in-app plan mode; a script against `?stats=1` | A script | It is a tool for making a picture, used rarely, and needs nothing the page does not already expose |
| 2026-12-23 | Merge tonight | Merge; leave for review | Leave | Justin is asleep and this changes what a table link can do |

---

## Context and Orientation

### Files touched
- `domain/map_scene.py` (new), `domain/battle_map.py`, `domain/table_state.py`, `db/base.py`, `alembic/versions/0071_battle_map_scene.py`
- `services/table_service.py`, `services/player_service.py`, `api/routers/table.py`
- `frontend/src/engine/grove/` (new: the built outdoor scene), `sceneData.ts` (new), `maps.ts`, `session.ts`, `Scene.tsx`, `EngineTable.tsx`, `Party.tsx`, `Walker.tsx`, `Post.tsx`, `Fx.tsx`, `Impact.tsx`, `Director.tsx`, `materials.ts`, `keys.ts`
- `frontend/public/engine/tex/` (CC0 textures from Poly Haven: bark, forest floor, earth, planks, a leaf sheet)
- `frontend/src/pages/TableView.tsx`, `components/table/RemotePanel.tsx`, `api/table.ts`, `api/types.ts`
- `tests/test_api/test_plan149_map_scene.py`, `tests/test_api/test_plan149_turn_moves.py`
- `docs/immersive_table.md`, `docs/data_dictionary.md`, `docs/SECURITY.md`, `ARCHITECTURE.md`

### Architecture layers involved
Domain, service, API, frontend. One additive migration. No new packages.

### Key terms defined
- **Scene:** the JSON on a battle map row. Shapes and heights in picture fractions and grid squares.
- **Deck:** a raised floor with any outline. **Span:** a ladder, stairs or bridge between heights. **Limb:** a tapered length of bark (a root, a bough). **Trunk:** a great tree. **Lamp:** a small light that casts no shadow. **Canopy:** the leaves overhead.
- **Free map:** one whose figures stand exactly where their tokens are, not snapped to the engine's cells. Any map with a scene, or with its grid drawn into the art.
- **Acting character:** the character whose turn it is while a fight is running.

---

## Concrete Steps
As listed in Progress.

---

## Validation
- `pytest -q tests/test_api/test_plan149_map_scene.py tests/test_api/test_plan149_turn_moves.py`: 28 pass.
  - Scene: stored trimmed, sent on the projection, refused when malformed or too large, cleared by an empty one.
  - Turn rule: free between fights; in a fight only the acting character's player; nobody on a foe's turn; free again when the fight ends; the shared link moves the acting character and follows the turn; it moves nobody between fights or on a foe's turn; a move past the edge lands on the edge; an unknown table is a 404; a character with no token is a 422 and nobody else moves instead.
- `npx tsc --noEmit -p tsconfig.app.json` and `npx eslint src/engine …`: clean.
- Locally (DuckDB, a scratch campaign with four characters and the private scene): the scene renders at 70 fps full quality; day, gold, night and ground-level views were screenshotted; "Move <name>" then a click on the ground moved the acting character's token on the server and the figure walked there.

### To put it on the live site
1. Merge. The migration adds one nullable column; the previous build ignores it.
2. Put a scene on a map: `PATCH /api/battle-maps/{id}` with `{"scene": {...}}`. Justin's is loaded by his private script.
3. Maps without a scene are unchanged.

---

## Rollback
Revert the merge commit and push. The `scene` column can stay; the older code ignores it. The turn rule goes with the revert: players move their tokens at any time again, and the shared link moves nothing.

---

## Known limits
- **The built look does not show the picture's own details.** Anything drawn on the map that the scene does not model is simply not there until "Painted" is on. A DM who needs a drawn detail seen should say so, or use Painted, or the flat map.
- Heights in the private scene are placeholders until Justin gives real ones.
- Figures walk in straight lines: up a ladder if the line crosses one, otherwise they step up onto a deck's edge.
- The shared link's move is as trusted as the table link itself. Anyone holding the link can move whoever's turn it is. The DM can always drag a token back.
- Movement is not measured against speed.
- Photoscanned plants and the lantern come from Poly Haven's CDN, as the engine's other props do. If it is unreachable the scene stands without them.
- The plants, grass and canopy are not shown in Fast mode at full density, and Fast has no shadows, so no dappled light.
