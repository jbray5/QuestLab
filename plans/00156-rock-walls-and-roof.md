# Plan 00156 — Rock walls and a roof for a map cut from rock

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/bedrock`, cut from `main` at `5f14052`.

---

## Purpose
The immersive table could stand boulders on a picture (Plan 152) but had no way to say "this
part of the map is solid rock". A map of a place under the ground showed its rock as flat black
floor with stones dotted on it: no walls, nothing overhead.

A scene can now carry a `bedrock`: a coarse plan of where rock is, how high it stands, and
whether the open ground between is roofed. The table builds walls along the plan's edge, the
rock's top behind them, and a roof that springs from the walls and climbs with the distance
from them.

It has to stay a table. So the rock is cut the way the great trunk's wall already is: whatever
stands between the camera and what it looks at drops to a low rim (`seeThrough`, crisp), and
where it is cut its plan shows dark on the floor so it still reads as solid. The roof faces
down, is drawn one-sided, and thins away as the camera climbs past the top of the walls, so a
view from above never has a roof in it and a view from the floor always does.

## Layers
- **domain** `domain/map_scene.py`: `SceneBedrock` (`rows`, `h`, `roof`, `under`) and
  `MapScene.bedrock`. No migration: the scene is one JSON column (0071).
- **frontend** `engine/sceneData.ts` reads it; `engine/maps.ts` `Bedrock`;
  `engine/grove/rockPlan.ts` builds the shapes; `engine/grove/Bedrock.tsx` draws them;
  `Scene.tsx` counts it as scene data; `materials.ts` gains the `cliff` set.
- **assets** `frontend/public/engine/tex/cliff_{diff,nor,rough}.jpg`: Poly Haven
  `rock_face_03`, CC0, 1k.

No new packages. Nothing new in the projection beyond the scene's own field, which is
player-visible like the rest of the scene: a plan says only where the picture is already rock.

---

## Progress
- [x] `SceneBedrock`, validators, tests (`tests/test_domain/test_plan156_scene_bedrock.py`)
- [x] `readScene` reads the plan; anything malformed is no plan
- [x] `rockShapes`: field from the plan, the line by marching squares, top, walls, roof, flat plan
- [x] `Bedrock`: materials, the cut, the roof's lift
- [x] Rock carries on past the picture's edge, so rock at the margin is thick enough to be a wall
- [x] Checked on a local table from five views: above, floor level, under the roof, along a
      passage, and from outside looking in
- [x] Docs: immersive table guide, data dictionary, codemap

---

## Decision log
| Date | Decision | Why |
|---|---|---|
| 2026-12-25 | The plan is a grid of hex digits in the scene, not read from the picture in the browser | Whoever writes the scene decides what is rock, once, with any tool; the table stays synchronous and every screen builds the same walls |
| 2026-12-25 | Sixteen levels a cell, smoothed, edge at a half | The edge lands between cells, so a plan at two cells to the square gives curved walls, and a 60 by 80 square map still fits the scene's size limit |
| 2026-12-25 | Walls are ribbons along the edge line, not a height field | A height field cannot stand a wall upright without stretching its texture |
| 2026-12-25 | The roof is one-sided and lifts with camera height; it has no window | A window through a roof shows sky inside a room. From under it the roof should be whole; from above it should not exist |
| 2026-12-25 | Cut rock shows its plan dark on the floor | A cut shell otherwise looks hollow, with the grid running through it |
| 2026-12-25 | A natural rock texture added (`cliff`) | The existing `rock` set is a block wall |

## Not done
- Not checked on the WebGPU table (`?gpu=1`, opt-in). Shader patches do not run on that
  renderer, so the roof will go at once at the lift height there instead of thinning.
- Tokens are not stopped by the walls. Movement is the DM's call, as on the flat map.
