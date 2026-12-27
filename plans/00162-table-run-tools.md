# Plan 00162 — Table run tools: a switch for phone actions, a turn checklist, map looks

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-26
**Last updated:** 2026-12-26
**Implemented by:** Claude
**Branch:** `feat/table-run-tools`, cut from `main` at `5e7ee1d`.

---

## Purpose
A DM who had Plan 161 for one day asked for the opposite at his own table: his players roll real
dice and say what they do out loud, and he wants the app to keep out of that. The same request
listed the small things a DM reaches for while running a fight on a shared map. Each is a
control on the DM's screen. None of them automates a rule.

## What was built

**1. Phone actions can be switched off for a session.** `sessions.player_calls` (default on).
Off: `turn_call_service.send` refuses, the target list is empty, waiting calls are closed with a
line saying why, and the phone goes back to how it worked before Plan 161 (its own roll helper,
its own cast and feature buttons). Nothing on the phone offers to send. Moving one's own token is
untouched. The switch is in the combat "more" menu of the DM screen.

**2. A turn checklist on the DM screen** (`components/table/TurnTicker.tsx`,
`stores/useTurnTicker.ts`). For whoever's turn it is: Action, Bonus, Move, Reaction, and one line
of free text. A combatant's ticks clear when its own next turn starts; a reaction spent off-turn
is ticked from a pick-list and clears the same way. The line is kept in a short log that scrolls
off. It lives in the DM's browser only (local storage): there is no API for it, so there is no
way for it to reach a player. The initiative tracker had nothing like it; this sits in the
tracker's own strip instead of being a second tracker.

**3. Notes by round, per map** (`table_states.map_dress[map].rounds`). The DM types
"3:+2, 4:+4"; the checklist shows the current round's note beside the round number. DM-only:
the players' projection never carries it.

**4. A DM-only tag on a token** (`Token.dm_tag`, 32 characters). Shown above the token and in
the token list on the DM's screens. The DM screen writes it from a "Bound to" pick-list of the
party; it means nothing to the app. `get_projection` blanks it, exactly as it blanks
`monster_id`.

**5. Rename a token from the DM screen**, before or after players can see it. The matching
combat row is renamed with it.

**6. A tray for tokens set aside** (`Token.aside`, `table_states.aside_label`). One click takes
a party token off the board and lists it in a small tray that everyone sees, under a name the DM
types; one click brings it back. While set aside its player cannot move it.

**7. A "lines" look for one map** (`map_dress[map].look = "lines"`). The board's picture is
redrawn in the browser as bright outlines on near-black (`lib/lineArt.ts`: blur, Sobel,
threshold; computed once per picture and cached; the stored picture is not changed). Party
tokens and other non-foe tokens keep their look; a foe token is an outline with its number. If the picture cannot
be read or the filter fails, the board falls back to the picture turned down and drained of
colour. Off is one click and immediate. The look belongs to the map it was set on, so other
floors are not affected, and the players' views follow it through the projection.
In the 3D view the same switch runs one post pass (`engine/Lines.tsx`): rims from the depth
buffer, drawn detail from brightness, 61 fps where the plain frame ran 63. In fast mode it is
only the frame turned down.

**8. Scene pieces** (`domain/map_scene.py`): a lamp may be `make: "silver"` (a large open
lantern built in code, `engine/grove/silver.ts`) with `marks` carved panels; a room dress
`ring` (small worked stones and a ring of candles round a plinth). `map_dress[map].mark` fills
the first carved panel with flat black, nothing else. Boughs under a roof now step out of the
camera's way at the ceiling's height instead of the open sky's.

**9. Removing a token players have not been shown** was already possible (the X on its chip);
a test now pins that it never appears in the projection before or after.

## Data
Migration `0075`: `sessions.player_calls BOOLEAN NOT NULL DEFAULT TRUE`,
`table_states.map_dress JSON`, `table_states.aside_label VARCHAR(24)`. Token fields live in the
existing `tokens` JSON.

## What players can and cannot receive
| Thing | In the players' projection |
|---|---|
| `look`, `mark` of the map they are shown | yes |
| `aside` on a token, `aside_label` | yes |
| `dm_tag` | never (blanked) |
| round notes | never (not a field of the projection) |
| the checklist | never (not stored on the server) |
| a token still held, renamed or tagged | never, same as before |

## Tests
`tests/test_services/test_plan162_table_run_tools.py`: the switch (send refused, targets empty,
waiting calls closed, combat state says so), the tag (stored, blanked, length), set aside
(listed, not movable by its player, label), a map's dress (look and mark reach players, round
notes do not, one map only, off again, bad notes refused), a waiting token taken away, and the
two scene fields.

## Decisions
- The switch defaults **on**: Plan 161 stays what it was for every other table.
- The tray and the tag are generic (a typed label, free text). What they mean at a table is the
  table's business and is not in the code.
- The checklist is client-side on purpose. A server copy would need its own DM-only guard, and a
  checklist does not need to survive a change of browser.
- No rule is automated by any of this.

## Not done
- A snapshot/restore of a session's table for practice runs.
- The lines look in the WebGPU path (`?gpu=1`).
