# Plan 00147 — Side quests: a check can roll a plain ability

## Status
[ ] Not started  [ ] In progress  [ ] Blocked  [x] Complete

**Started:** 2026-12-16
**Last updated:** 2026-12-16
**Implemented by:** Claude
**Branch:** `feat/quest-italics`, on top of Plan 146, so one merge covers both. Justin merges.

---

## Purpose
Justin's story side handed over Nya's quest (40 steps, final text). Some of its checks are plain Constitution or Wisdom checks. A check step only took the 18 skills, so the server refused the whole quest. The handoff said to build nothing new, so this went back to Justin, who approved it.

When done, the DM can pick any of the six abilities for a check, alone or next to skills. The player sees the ability with its modifier and rolls it like a skill.

The quest itself is loaded by a script outside the repo (the campaign's story never goes in this public repo), as a draft that Justin sends.

---

## Progress
- [x] Domain: `ABILITIES`; `QuestStep.skills` takes their names too (any case, each once)
- [x] Service: `_check_bonuses` adds the six modifiers to the 18 skill bonuses, for the phone and the roll
- [x] Phone: the "why" line says where the modifier comes from; a step that offers an ability says "one", not "skill"
- [x] Editor: "What they can roll" lists Skills and Abilities
- [x] Tests: 11 service
- [x] Loader outside the repo, and the local Try Quest Creator loads the quest
- [x] Local walk (below)
- [x] Data dictionary
- [x] Full gate

---

## Surprises and Discoveries
- Everything after the roll (the 3D die, the result, "So far", "What players did") already printed whatever name the log held, so none of it changed.
- The phone's "why" line fell back to Dexterity for a name it didn't know. `questCheckSpec` sends abilities to the same words the Character tab uses.

---

## Decision Log

| Date | Decision | Options | Chosen | Reason |
|---|---|---|---|---|
| 2026-12-16 | Where an ability goes | A new `abilities` field; the same `skills` list | The same list | The names don't overlap, the player picks one of them either way, and every quest already stored still reads the same |
| 2026-12-16 | Check or save | Plain modifier; add saving throw proficiency | Plain modifier | They're written as checks; a save's proficiency doesn't count on a check |
| 2026-12-16 | Words on the phone | Reword every check; only steps that offer an ability | Only those | Earlier quests must look exactly as they did |

---

## Context and Orientation

### Files touched
- `domain/side_quest.py`, `services/side_quest_service.py`
- `frontend/src/api/sideQuests.ts`, `frontend/src/lib/sideQuests.ts`, `frontend/src/pages/player/{QuestScreen.tsx,rolls.ts}`, `frontend/src/components/side-quests/{StepCard,TryIt}.tsx`
- `tests/test_services/test_plan147_ability_checks.py`
- `docs/data_dictionary.md`

### Architecture layers involved
Domain, service, frontend. No migration: steps are JSON, and `skills` was already a list of names.

### Key terms defined
- **Plain ability check:** a d20 plus the ability's modifier, with no proficiency.

---

## Concrete Steps
As listed in Progress.

---

## Validation
- `pytest -q tests/test_services/test_plan147_ability_checks.py`: 11 pass.
- Locally, with the quest loaded by its loader:
  - Every route through the graph ends on the last two steps. 23 practice runs through the API cover every pair of answers that can happen together. Words match the handoff exactly, and no response carries a DC, a link or a step not reached yet.
  - 24 real runs on that database only: the damage step takes temp HP first, never goes below 1 HP and says what it took. No item, and no other sheet field changed. The other characters can't read the run or its replies.
  - On the phone (WebKit and Chromium, 390 wide, one with reduced motion): seven runs, with both abilities picked on the check that offers two. The 3D die lands on all seven checks.
  - The editor: adding and removing an ability changes only that step.

### For Hollowmere (prod)
1. Merge before the Thursday-night freeze.
2. Double-click `F:\DnD\QuestLab\side-quests\Load Grounded.cmd` and paste your token. It waits for the deploy, adds the quest as a draft and checks every word.
3. Play it yourself as Sarranthia or Steven, then Remove that practice run.
4. Send it to Nya only.

---

## Rollback
Revert the commit only if no stored quest offers an ability: the older version refuses to read a step that names one. Change those checks to skills first, or delete the quest.
