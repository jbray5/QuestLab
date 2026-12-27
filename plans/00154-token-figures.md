# Plan 00154 — A token set up ahead of a fight carries its creature's figure

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-24
**Last updated:** 2026-12-24
**Implemented by:** Claude
**Branch:** `feat/token-figures`, cut from `main` at `e80b83b`.

---

## Purpose
A monster token gets its 3D figure and its art from the stat block of the combat row it stands
for. A token placed before any fight has no row, so on the immersive table it stood as the plain
default figure until initiative was rolled. With Plan 153 a DM now sets whole scenes up ahead of
time, and showing them should show the right creatures.

A token may now name the stat block it stands for (`Token.monster_id`). The projection uses it
for `model_url`, the height and the art when no combat row gives one; once a row stands behind
the token, the row's stat block wins, as before.

No migration (tokens are JSON on `table_states`), no new packages.

---

## Kept off the players' screens
`monster_id` is DM-side. `table_service._resolve_figures` reads it and blanks it, so the
projection never carries a stat block's id (a signed-in account can read a stat block by id).

---

## Progress
- [x] `Token.monster_id`; `_resolve_figures` falls back to it and blanks it
- [x] Tests: `tests/test_services/test_plan154_token_figures.py`
- [x] Docs: codemap, data dictionary
- [ ] The DM's "+ Foes (combat)" could stamp it on the tokens it makes (they have a row already)

---

## Decision log
| Date | Decision | Why |
|---|---|---|
| 2026-12-24 | A field of its own, not the stat block's id in `ref_id` | `ref_id` is sent to players (it ties a token to its turn); a stat block's id should not be |
