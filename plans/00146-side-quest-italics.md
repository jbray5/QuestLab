# Plan 00146 — Side quests: paragraphs in italics, and a shown reward that says what it does

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-16
**Last updated:** 2026-12-16
**Implemented by:** Claude
**Branch:** `feat/quest-italics`, off main. Justin merges.

---

## Purpose
Justin's story side handed over Thane's quest (24 steps, his final text). Two things in it had nowhere to go: some paragraphs are handwriting and have to show in italics, and its display-only reward has a name and a line saying what it does. Step text was plain only, and a shown reward (Plan 145) was one line.

When done, the DM can tick any paragraph of a step to show it in italics, on the phone and when rereading. A shown reward can have lines under its name, set smaller on the reward card, the rewards list, the DM's preview and "What players did". It still grants nothing.

The quest itself is loaded by a script outside the repo (the campaign's story never goes in this public repo), as a draft that Justin sends. It reuses Plan 144's 3D die and reward card. No glow, no big line.

---

## Progress
- [x] Domain: `QuestStep.italics` (trimmed, each once), `italics_in(words)`; a line that isn't a paragraph is a send problem; `italics` on `QuestStepView` and `QuestHistoryItem`
- [x] Service: the current step and the history carry the italics of the words that phone got
- [x] Phone: `Words` sets those paragraphs in `<em>`; `ShownReward` sets the lines under a reward's name
- [x] Editor: "In italics" under "How it looks", a tick per paragraph, which follows edits to its words; "Reward to show" takes several lines; Try it and "What players did" match
- [x] Tests: 5 service
- [x] Loader outside the repo, and the local Try Quest Creator loads the quest
- [x] Local walk (below)
- [x] Data dictionary, SECURITY, ARCHITECTURE
- [x] Full gate

---

## Surprises and Discoveries
- `shown_reward` already kept line breaks: only the one-line input and the phone's markup flattened them. So the reward's second line needed no new field and no API change.
- Alegreya's italic face already ships with the app, so it's a real italic, not a slanted one.
- The repo moved to `F:\dev\questlab`; the older loaders outside the repo still point at the OneDrive copy's Python, which is gone. The new loader and the local Try Quest Creator use the new path.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-16 | How to mark italics | `*markup*` in the text; a field naming paragraphs | A field (`italics`), like `shout` | Text stays plain, so an asterisk in an older quest can't change how it reads; the server can check it |
| 2026-12-16 | Whole paragraphs or any words | Any span; whole paragraphs | Whole paragraphs | It's what the quest needs; a letter or a page is set apart by paragraph |
| 2026-12-16 | Can it change after sending | Frozen; editable | Editable | A look, like Plan 144's: it changes nothing about a run |
| 2026-12-16 | The reward's line of text | A second field; lines under the name in `shown_reward` | Lines under the name | Nothing new to store or send; a one-line reward looks exactly as before |

---

## Context and Orientation

### Files touched
- `domain/side_quest.py`, `services/side_quest_service.py`
- `frontend/src/api/sideQuests.ts`, `frontend/src/lib/sideQuests.ts`, `frontend/src/pages/player/QuestScreen.tsx`, `frontend/src/components/side-quests/{Words,StepCard,RewardsPanel,TryIt,QuestResults}.tsx`
- `tests/test_services/test_plan146_italics.py`
- `docs/data_dictionary.md`, `docs/SECURITY.md`, `ARCHITECTURE.md`

### Architecture layers involved
Domain, service, frontend. No migration: steps are JSON, and a step without `italics` has none.

### Key terms defined
- **Shown reward:** a label listed as a reward when a step is reached. It grants nothing (Plan 145).
- **Look:** a presentation setting that changes nothing about where a run goes or what it pays.

---

## Concrete Steps
As listed in Progress.

---

## Validation
- `pytest -q tests/test_services/test_plan146_italics.py`: 5 pass.
- Locally, on a fresh database, with the quest loaded by its loader:
  - Through the API in practice: all 24 combinations of the first choice (3), the first check (2) and the ending (4). Each walks exactly the handoff's routing table and ends on Step 23 or 24. Every step's words, checked against the handoff itself, are exact. No response carries a DC, a link, the reward or a paragraph of a step not reached yet. The sheet, bag, catalog and other quests don't change.
  - On the phone (WebKit and Chromium, 390 wide): seven runs. Italics on the two handwriting steps only, also in "So far". The 3D die lands with roll, modifier, total and verdict. The reward card only on Step 23: the name and its line, no picture, no coins. No glow, no big line, no shake.
  - Reduced motion: the flat die and a still card.
  - A real run, on that database only: no item in the bag and no sheet field changed. "What players did" shows both replies labelled Step 2 and Step 16, and the reward with its line.
  - The editor: ticks match, editing a ticked paragraph keeps it ticked, and a save changes only what was edited.

### For Hollowmere (prod)
1. Merge before the Thursday-night freeze.
2. Double-click `F:\DnD\QuestLab\side-quests\Load A Dream Homecoming.cmd` and paste your token. It waits for the deploy, adds the quest as a draft and checks every word.
3. Play it yourself as Sarranthia or Steven, then Remove that practice run.
4. Send it to Thane only.

---

## Rollback
Revert the commit. `italics` stays in the step JSON, ignored, and those paragraphs read upright. A shown reward's lines run together on one line.
