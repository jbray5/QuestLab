# Plan 00161 — Turn calls: a player says what they do, the DM rules on it

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-25
**Last updated:** 2026-12-25
**Implemented by:** Claude
**Branch:** `feat/turn-calls`, cut from `main` at `c0118b5`.

---

## Purpose
A DM running a table online asked for two things.

1. Players move their own token whenever they like until initiative is rolled. **Already true**
   since Plan 149 on a player's own link (`player_service.move_own_token`): free between
   fights, own turn only inside one. Checked again here; nothing changed.
2. Inside a fight, a player acts or casts from the phone, and it **goes to the DM first**: the
   DM allows it, changes it, or refuses it. Until now the phone only rolled dice onto the TV
   and spent its own spell slot; the DM heard the result out loud and typed it into the tracker.

## The rule
**Nothing a player sends changes the game until the DM allows it.** Sending stores a request.
Allowing is the only place hit points move and a slot or a feature use is spent.

## What was built
- **A call** (`domain/turn_call.py`, table `turn_calls`, migration `0074`): who, what it costs
  on the turn (action, bonus action, reaction, no action), the option's name and numbers, the
  targets, the attack total and the die that was kept, the damage or healing rolled, a note,
  and what allowing it would spend (a spell row and slot level, or a feature row and amount).
  Status `waiting` → `allowed` | `refused` | `withdrawn`.
- **Sending** (`turn_call_service.send`): a fight must be running with the character in it; it
  must be the character's turn unless the call is a reaction; every target must be a combat
  row the players can see (Plan 153: an unseen row and an unknown id get the same refusal);
  the slot or feature use must be there *now* (checked, not spent); at most four calls of one
  character wait at once.
- **Ruling** (`turn_call_service.rule`, campaign owner only): refuse with a sentence, or allow.
  Allowing takes the DM's own effect (damage, healing, none) and per-target amounts when they
  differ from what was sent; spends the slot or use first, so one that is gone stops the
  ruling before any hit point moves; then applies each amount. A character's hit points go
  through the sheet (temporary hit points first), anyone else's through the fight's row, so
  the existing strike effects and the phone's hit-point flash play as they do for a DM edit.
  `spend: false` allows it without spending.
- **A fight that ends** refuses whatever is still waiting ("The fight ended.").
- **The phone** (`pages/player/`): in a fight the turn screen's buttons open one sheet
  (`ActSheet.tsx`): pick who it is for, the slot for a leveled spell, roll to hit and for
  damage on the phone (shown on the TV as before) or type real dice, add a note, send.
  `CallsPanel.tsx` lists what was sent and the answer ("It misses.", "The DM changed it: 3
  damage to …", "The DM said no. …"), and a waiting call can be taken back. The Spells tab's
  Cast does the same while a fight runs. Outside a fight nothing changed.
- **The DM's screen** (`components/table/TurnCallQueue.tsx`, mounted on the session HUD): a
  card per waiting call with each target's armour class and hit points beside the roll, a
  "hits"/"misses" reading, an amount box per target, add or remove a target, what it spends
  with a tick box, a line back to the player, and Hit / Miss / Refuse.
- **Live**: `pc.call.updated` on the character's stream and `session.calls.updated` on the
  campaign's (`integrations/event_bus.publish_turn_call`); both carry ids only. Both screens
  also poll as a net under the stream.

## What a player's phone can and cannot get
- Its own calls, by name: target names, what it sent, the answer, the amounts that landed.
- The list of who it may aim at: id, name, side, itself, out of the fight. Rows the players
  have not been shown are left out.
- Never a target's armour class or hit points, never another character's calls.

## Layers
- **domain** `turn_call.py`.
- **db** `repos/turn_call_repo.py`, `alembic/versions/0074_turn_calls.py`. No foreign keys: a
  call must never block deleting a session or a character; `session_service.delete_session`
  clears a session's calls.
- **services** `turn_call_service.py` (all rules and the owner check, through
  `session_service.get_session`); `player_service.check_cast` / `own_feature` (the cast rules,
  read-only); `session_service.clear_combat_state` closes waiting calls.
- **api** `routers/turn_calls.py`: `/play/{pc_id}/calls…` (capability link) and
  `/sessions/{session_id}/calls…` (authenticated DM).
- **frontend** `api/play.ts`, `api/turnCalls.ts`, `pages/player/{actContext,acts,ActSheet,CallsPanel}`,
  `NowTab`, `SpellsTab`, `PlayerApp`, `components/table/TurnCallQueue.tsx`, `SessionHud`,
  `hooks/useEventStream.ts` (the two event names).

## Tests
`tests/test_services/test_plan161_turn_calls.py` (the rule, the DM's edits, what a phone sees,
what is spent and when) and `tests/test_api/test_plan161_turn_calls_api.py` (routes, statuses,
who may reach the DM's half).

## Not done, on purpose
- No rules engine: the app does not decide whether an attack hits or a spell is legal. It
  shows the roll beside the armour class and the DM decides.
- Conditions, movement and concentration checks are not part of a call.
- The shared table screen (no player link) cannot send calls.
- A feature that is a pool the player sizes (Lay on Hands) still spends from the Character tab.

## Known limits
- A reaction's strike effect on the 3D table comes from whoever's turn it is, as for any
  hit-point change made mid-turn.
- The attack total is what the phone reports. A player's link could report a number it did
  not roll, exactly as a player can type "real dice" today; every phone roll still shows on
  the table's roll log.
