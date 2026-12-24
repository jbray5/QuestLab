# Plan 00153 — Setting the table ahead: tokens the players are not shown yet

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-24
**Last updated:** 2026-12-24
**Implemented by:** Claude
**Branch:** `feat/table-staging`, cut from `main` at `e126a26`.

---

## Purpose
A DM prepares a scene before the players reach it: where each creature stands, and a few more
kept to bring in later. Until now every token on a session's table went to every player screen
the moment it was placed, so the only way to keep a creature back was not to place it, and then
to place seven by hand in front of the table.

This plan lets a token wait. A waiting token is on the DM's screens only. It is not hidden on
the players' screens: it is not sent to them. One action shows every waiting token on the map at
once; a token with no place yet waits in a tray and is dropped onto the map by hand.

It also gives a monster card a run note: a few lines of the DM's own on how they mean to run the
creature, read at the top of the card mid-fight.

One migration (0072, additive): `monster_stat_blocks.run_note`. No new packages.

---

## What a token can now say
`Token.stage` (stored with the token, on `table_states.tokens`):

| Value | Means | Players are sent |
|---|---|---|
| none | on the table like any other | the token |
| `held` | standing on the map where the DM put it | nothing |
| `tray` | no place yet; kept in the DM's tray | nothing |

While a token waits, its `floor` names the one map it was set up on. A map change does not move
it or re-floor it, and the DM's canvas draws it only on that map.

---

## What is kept off every player surface
`services/table_stage.py` is the one place that decides which combat rows stand behind waiting
tokens (by id, or by name once initiative has re-made the rows), so every surface agrees:

| Surface | Before the DM shows it |
|---|---|
| `GET /table/{session_id}` tokens | the token is absent |
| the same projection's turn order, turn glow and "down" marks | its row is absent |
| a player's phone (`turn_state`: order and who is up) | its row is absent; "who is up" is blank on its turn |
| `pc.turn.changed` events | no name on its turn |
| `table.fx` (hits, heals, downs) | not published for it; a hit it deals has no source |

A stored `stage` this code does not recognise keeps the token back too.

---

## The DM's side
- `POST /sessions/{id}/table/show` — every `held` token on the showing map, or only `ids` / a `group`.
- `POST /sessions/{id}/table/place` — a `tray` token lands at a point on the showing map and is
  shown from that moment (or stays waiting with `keep_back`).
- The Live pane, the Table console and the 3D board: waiting tokens are drawn dimmed with a dashed
  ring; "Show the players (n)"; an eye on each token in the roll call to show it or take it back;
  a tray row (pick, then tap the map).
- "+ Foes (combat)" no longer makes a second token for a row that a token set up beforehand
  already stands for (also fixes doubles after a re-roll).
- `GET /monsters` and `GET /monsters/{id}` return `run_note` only to someone who may edit the row.

---

## Progress
- [x] `Token.stage`; projection, phone order, turn events and table effects leave waiting rows out
- [x] Waiting tokens stay put across map changes
- [x] Show and place routes, DM-only
- [x] DM screens: the look, show all, per-token toggle, tray
- [x] Run note on monsters (migration 0072), author-only on reads
- [x] Tests: `tests/test_services/test_plan153_table_staging.py`, `tests/test_api/test_plan153_table_staging_api.py`
- [x] Docs: codemap, security, data dictionary, testing
- [x] Also here: a rise whose outline ends at the picture's edge no longer dips there (`engine/maps.ts`)
- [ ] The immersive table could bring a shown token in with an entrance instead of a pop

---

## Surprises
- Rolling initiative deletes and re-makes every combat row, so a token's stored reference is stale
  from the first roll on. Pairing by name, one token to one row, was already how the projection
  re-linked tokens; the same pairing now decides which rows wait.
- A whole-list token write from an open DM page can undo a server-side change made in between.
  Show and place therefore run on the server and the page takes the server's copy back.

---

## Decision log
| Date | Decision | Why |
|---|---|---|
| 2026-12-24 | Waiting tokens are left out of the projection, not flagged in it | The table link has no sign-in and players can read what their page is sent |
| 2026-12-24 | One `stage` field with two values, not two booleans | A token is in exactly one place; an unknown value can then fail closed |
| 2026-12-24 | A waiting token is tied to one map through `floor` | A scene set up for one map must not travel, or be rescaled, when the table shows another first |
| 2026-12-24 | The run note is a new column, not `dm_note` | `dm_note` is an Obsidian path rendered as a link; this is prose read on the card |
