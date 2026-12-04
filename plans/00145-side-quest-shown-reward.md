# Plan 00145 — Side quests: a reward that's shown but grants nothing

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-03
**Last updated:** 2026-12-03
**Implemented by:** Claude
**Branch:** `feat/quest-effects` (on top of Plan 144, which it needs). Justin merges.

---

## Purpose
Justin's story side handed over Creed's quest (33 steps, his final text). Two of its endings give the player something the DM wants to show as a reward without tracking it: no catalog item, nothing in the bag, no change to the sheet. Until now a step could only pay gold and catalog items, and both are granted.

When done, the DM can give any step a **reward to show**: one short label. When a player reaches that step, their phone lists it with the other rewards (on the reward card too), the DM's "What players did" lists it the same way, and nothing is added to the character. It's words, so it can change after sending, like the step's text.

The quest itself is loaded by a script outside the repo (the campaign's story never goes in this public repo), as a draft that Justin sends. It reuses Plan 144's 3D die and reward card. A card with no picture now shows no picture area instead of plain parchment.

---

## Progress
- [x] Domain: `QuestStep.shown_reward` (trimmed, 120 at most); an ending with only a shown reward counts as having a reward; `shown` on `QuestLogEntry` and `QuestOutcome`
- [x] Service: arriving writes `shown` into the log entry (real and practice runs alike); nothing is granted; the phone's outcome carries it
- [x] Phone: the shown reward is a reward line in "What you got" and on the reward card; a card with no picture has no picture area
- [x] Editor: "Reward to show" in "Rewards when reached"; the DM's preview and "What players did" list it
- [x] Tests: 7 service
- [x] Loader outside the repo, and the local Try Quest Creator loads the quest
- [x] Local walk: every path, the Step 31 → 5 jump, the reply in "What players did", gold only on its ending, no item and an unchanged sheet on every path, reduced motion
- [x] Data dictionary, SECURITY, ARCHITECTURE
- [x] Full gate

---

## Surprises and Discoveries
- A step that leads back to a lower-numbered step isn't a loop if nothing after it leads back. The cycle check walks the graph, not the numbering, so it already allows this, and no step is reached twice in one run.
- The phone has no "step X of N" counter, so a jump to a lower step number has nothing to break there. Its "So far" list and the DM's step labels read the run's own history, so they stay right after the jump.
- A step's rewards are logged on the move that got there (the previous step's entry), so `shown` sits beside `gp` on that entry. The DM's results already show them together.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-03 | How to show a reward that grants nothing | A catalog item that's never granted; a line in the text; a step field | A step field (`shown_reward`), logged on arrival as `shown` | No item to create or hide; Play again's take-back never sees it, because it isn't an item |
| 2026-12-03 | Can it change after sending | Frozen like gold and items; editable like words | Editable | It pays nothing, so changing it changes nothing about a run |
| 2026-12-03 | Its icon on the phone | The bag icon items use; a neutral one | A neutral gift icon | It isn't in the bag, so the bag icon would send the player looking for it |
| 2026-12-03 | A reward card with no picture | Plain parchment; no picture area | No picture area | A card can be just the rewards; a picture that fails to load still falls back to parchment |

---

## Context and Orientation

### Files touched
- `domain/side_quest.py`, `services/side_quest_service.py`
- `frontend/src/api/sideQuests.ts`, `frontend/src/lib/sideQuests.ts`, `frontend/src/pages/player/QuestScreen.tsx`, `frontend/src/components/side-quests/{RewardsPanel,TryIt}.tsx`
- `tests/test_services/test_plan145_shown_reward.py`
- `docs/data_dictionary.md`, `docs/SECURITY.md`, `ARCHITECTURE.md`

### Architecture layers involved
Domain, service, frontend. No migration: steps and the run log are JSON.

### Key terms defined
- **Shown reward:** a label listed as a reward when a step is reached. It grants nothing.

---

## Validation
- `pytest -q tests/test_services/test_plan145_shown_reward.py`: 7 pass (and Plan 144's 8 still pass).
- Locally (WebKit, 390 wide), on a copy of the local Try Quest Creator data, with Creed's quest loaded by the local loader and sent to Creed in that copy only:
  - The loader swaps an untouched old draft for the final; loading again changes nothing, and every other quest (The First Night, What Mira Asks) is byte-for-byte the same.
  - All six paths the handoff lists, through the API on a real run with Play again between: each walks exactly the routing table's steps and ends on 28, 29 or 33. Step 3 offers Investigation and Nature; all four checks ask for the 3D die.
  - Gold: +40 only on the Step 28 ending; 0 on 29 and 33. The shown reward on 28 and 29, none on 33. Creed's bag (with a shield added first) and his whole sheet apart from gold are unchanged on every path.
  - On the phone: no glow; Step 31 → Step 5 works and "So far" lists Steps 1, 2, 30 and 31; the die draws and lands with roll, modifier, total and verdict; no shake or line buzz anywhere. Step 28's card: coins, "+40 gp", then the label, no picture. Step 29's card: the label only, no coins. Step 33: no card.
  - Reduced motion: the flat die and a still card.
  - "What players did": the reply labelled Step 25 (Step 32 on the camp path) and the label as "Got: …". The editor shows "Reward to show", editable after sending.

### For Hollowmere (prod, after merge)
1. Wait about 7 minutes after merging, then double-click `F:\DnD\QuestLab\side-quests\Load A Name in a Ledger.cmd` and paste your token. It adds the quest as a draft and checks every word.
2. Play it yourself as Sarranthia or Steven, then Remove that practice run.
3. Send it to Creed only.

---

## Rollback
Revert the commit. The field stays in the step JSON and the `shown` key in run logs, both ignored. Quests read as before.
