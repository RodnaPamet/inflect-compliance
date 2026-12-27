# 2026-12-24 — The reasoning registers say what is true

**Commit:** `docs(reasoning): decide the register again, and say what is left`

## Design

`docs/reasoning/` holds the plan, its review and its register of gates. An audit of the whole programme found the code
mostly repaired and these three documents still wrong: rows marked PASS by the agent that built them, with "owner review
and CI pending" still on them after they had merged; a plan whose "blocked" list named things already on
main; and a review that misquoted the plan it reviewed.

The register was decided again, row by row, under one rule. **PASS needs both** the named checks on a merged commit
**and** a recorded independent review. Everything else is one of:

| Word | Means |
|---|---|
| OVERTURNED | It was passed, and the review of 24 December showed the claim was false. The row names the finding and the repair |
| FAILED | It was run, and one named case does not hold |
| BLOCKED | It waits for a person, a service, a merge or the owner, and the row says which |
| FIXED / PARTLY FIXED | A defect row, with the merge that carries the repair |

The roadmap now opens with a short answer to "is it complete?" (no), then what the code does, then the history. It gained
a table of what was replaced and whether the owner agreed, rough sizes, and a closing table: done, can be done now,
blocked by whom.

## Files

| File | Role |
|---|---|
| `docs/reasoning/Review.csv` | 36 rows decided again; two added for the completion packages and two for the defects the final review found |
| `docs/reasoning/ROADMAP.md` | Standing first; the replaced requirements; sizes; the closing table |
| `docs/reasoning/REVIEW.md` | Seven statements corrected in place, each listed at the end |
| `CLAUDE.md` | The bounded read written down as one rule, beside `findMany` |

## Decisions

- **"PASS" was withdrawn where no review had happened**, even where the later review found nothing: the two C4 rows that
  keep it (the edge cap, naming the bound) say that their review came after the merge.
- **The reviewers were agents, and the text says so.** No person has reviewed any of this. Their records live in the run
  that made them, not in the repository, and the register says that too.
- **Six replaced requirements are marked "not asked".** The reasons are sound, but nobody recorded the owner's agreement,
  so the page asks for it rather than implying it.
- **F5.H is FAILED, not reworded.** The case says a seller sees no payment detail, and a seller sees two amounts. Changing
  the case or the screen is the owner's choice.
- **Merged commits replace branch names.** Completion package FC2 merges in the same commit as the
  register, so its rows say so: a commit cannot name itself.
- **No test judges what the register says.** This repository does not gate CI on prose (`CLAUDE.md`, "Never gate CI on
  prose"). One guard does read the file, as it reads every table here: it looks for product files that name the offline
  snapshot check, and it lets `docs/reasoning/Review.csv` through, because the register cites those files. The register's
  shape was checked once with a throwaway script: every row has every cell the decision needs, and every cited file
  exists.
- **A cited commit is one GitHub answers for.** A merge commit is on main; a repair made before the merge is named by the
  commit its pull request holds. The first version of the F2 and F3 rows named four ids from before a rebase, which only
  one machine had; every id was then asked of GitHub, not of the local clone, where they all looked real.
- **No count of schema files.** The F4 correction said eight, and payroll had already made it nine. It says "several".
- **The review stays a historical record**, corrected where it was wrong about its own subject on the day it was written.
  What changed since is a dated note beside the old text.

Change class: STANDARD, documents only. Rollback: revert the commit.
