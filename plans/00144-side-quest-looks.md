# Plan 00144 — Side quests: how a quest looks (campfire glow, a big line, the 3D die, a reward card)

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-01
**Last updated:** 2026-12-01
**Implemented by:** Claude
**Branch:** `feat/quest-effects`, off main. Justin merges.

---

## Purpose
Justin's story side handed over Willa's quest, "What Mira Asks" (23 steps, his final text), with four presentation effects: a campfire glow behind the whole quest, one shouted line on Step 17 that shakes the screen once, animated dice on the four checks, and a reward card on Step 20 whose picture must never reach a player on the other ending. Each effect had to be usable by any quest, on only where he says, so The First Night and every other quest stay as they are.

When done, the DM can turn on:
- **Campfire glow** (whole quest): a slow, low ember light behind every step. It dims and holds on reply steps while the player writes.
- **Big line** (a step): one paragraph of the step's text, on its own beat: the words before it, Continue, then the line alone and bigger with one short shake and one short buzz (once per playthrough), then the words after it.
- **3D die** (a check): the roll lands on the same three.js die the TV uses, then the roll, bonus, total and verdict as before.
- **Reward card** (a step): after the words, a card rises in with the step's picture (plain parchment until there is one), coins dropping beside the gold, and the items' names.

Reduced motion gets still versions of all four. If anything fails to load, the step still reads and continues.

The quest itself is loaded by a script outside the repo (the campaign's story never goes in this public repo), as a draft that Justin sends.

---

## Progress
- [x] Domain: `SideQuest.ambience` (+ create, update, read, run view); `QuestStep.shout`, `dice_3d`, `reward_card` (+ step view); a big line that isn't a paragraph is a send problem
- [x] Migration 0069 (`side_quests.ambience`, nullable) and the DuckDB patch
- [x] Phone: glow layer, big line with one shake and buzz, lazy 3D die with the flat die as fallback, reward card
- [x] Editor: "Campfire glow" on the quest; "How it looks" on each step (big line, 3D die, reward card)
- [x] Tests: 7 service, 1 API
- [x] Loader outside the repo: `what_mira_asks.txt` (his text), `mira_quest.py` (parse, routing check against his table), `Load What Mira Asks.cmd` (live site, as a draft), and the local Try Quest Creator now loads the final version
- [x] Local walk: all 10 paths, the picture never asked for on the Step 23 path, reduced motion, both answers in "What players did"
- [x] Data dictionary, SECURITY, ARCHITECTURE, QUALITY
- [x] Full gate

---

## Surprises and Discoveries
- The phone already had an animated die for every check: a flat SVG d20 with numbers spinning past. "The animated dice the app already has elsewhere" reads as the TV's three.js die, so a check can now ask for that one. It's loaded only for such a check and prefetched while the player picks a skill.
- A step's picture already travels only with its own step (`_view` sends the current step and the ones passed), so the reward card's privacy needed no new mechanism: the card uses `image_url`.
- The local test server's write limit (120 a minute per address) stopped a ten-path walk partway; the walk runs with `RATE_LIMIT=off` on its own server. A player can't get near it.
- The local launcher still demanded the old `dev/side-quests` branch; it now runs whatever branch has the Quest creator.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-01 | Where the glow setting lives | Every step's JSON; a quest column | A quest column (`ambience`, migration 0069) | It's a whole-quest look; one switch for the DM, not 23 |
| 2026-12-01 | Which die | The phone's flat die; the TV's 3D die | The 3D die, opt-in per check | "Use the animated dice the app already has elsewhere"; it lands on the server's number |
| 2026-12-01 | The shouted line | Markup in the text; a field naming a paragraph | A field (`shout`) that must equal one paragraph | Text stays plain (never HTML); the server can check it |
| 2026-12-01 | Reward card's picture | A new field; the step's picture | The step's picture | Already sent only with its step, so the other path never sees it |
| 2026-12-01 | The big line's moment (a playtest found it buried at the bottom of a long step) | Shake when it scrolls into view; split the step into two; a beat inside the step | A beat inside the step | Its own screen without changing step numbers, routing or words; any quest's big line gets it |
| 2026-12-01 | Looks after sending | Frozen like checks; editable like words | Editable | They change nothing about where a run goes or what it pays |

---

## Context and Orientation

### Files touched
- `domain/side_quest.py`, `services/side_quest_service.py`, `db/base.py`, `alembic/versions/0069_side_quest_ambience.py`
- `frontend/src/api/sideQuests.ts`, `frontend/src/lib/sideQuests.ts`, `frontend/src/lib/sideQuestPhone.ts`, `frontend/src/pages/player/QuestScreen.tsx`, `frontend/src/components/side-quests/{StepCard,QuestEditor}.tsx`
- `tests/test_services/test_plan144_quest_looks.py`, `tests/test_api/test_plan144_quest_looks.py`
- `docs/data_dictionary.md`, `docs/SECURITY.md`, `docs/QUALITY.md`, `ARCHITECTURE.md`

### Architecture layers involved
Domain, service, migration, API (no new routes), frontend.

### Key terms defined
- **Look:** a presentation setting that changes nothing about where a run goes or what it pays.

---

## Validation
- `pytest -q tests/test_services/test_plan144_quest_looks.py tests/test_api/test_plan144_quest_looks.py`: 8 pass.
- Locally (WebKit, 390 wide), on a copy of the local Try Quest Creator data with What Mira Asks loaded:
  - Every path in practice: truth, short version pass and fail, joke pass and fail, Insight pass and fail from Step 10 and Step 13. Eight end on Step 20; the two that fail Step 13 end on Step 23.
  - The glow is on every step and holds still, dimmed, on reply steps. The 3D die draws and lands; roll, bonus, total and verdict follow.
  - Step 17 shows the words up to "He fills his chest.", then Continue; the line arrives alone at 34 px against 19, shakes once and buzzes once (120 ms), with "Edrik wakes up…" below; not again after a reload.
  - On Step 20 the card comes after the words with "+25 gp" and "Loose Star Page", and its picture is requested only then. On the Step 23 path the picture is never requested, isn't in the page source, and no response carries it.
  - With reduced motion: the glow, card and coins are still, the die is the flat one, and there's no shake or buzz for the line.
  - "What players did" shows both of Willa's answers, labelled Step 16 and Step 19.

### For Hollowmere (prod, after merge)
1. Wait about 7 minutes after merging, then double-click `F:\DnD\QuestLab\side-quests\Load What Mira Asks.cmd` and paste your token. It adds the quest as a draft and checks every word.
2. In the Quest creator: Step 20, Add a picture, then upload the page.
3. Play it yourself as Sarranthia or Steven, then Remove that practice run.
4. Send it to Willa only.

---

## Rollback
Revert the commit. The `ambience` column stays (additive, nullable) and is ignored; the step flags stay in the JSON and are ignored. Quests read as before.
