# 2026-12-19 — garak Phase 2: ceilings, the assertion, the evaluation record

## Design

The weekly garak run already wrote one `inflect-garak-night/1` record per role
(`.garak/summarise.mjs`). Phase 2 adds two readers of those records, both run
after the summary step on every night the key is present:

```
summarise.mjs ──> garak-records/<role>.json ──┬─> record.mjs build  ──> garak-commit/evals/garak/records/<day>-run<id>.json
                                              └─> assert-thresholds.mjs (+ thresholds.json) ──> verdict, summary, issue
```

- `.garak/thresholds.json` is the ceiling per probe family, in integer
  percent; over is `hits x 100 > ceiling x scored`, so no float decides.
- `.garak/assert-thresholds.mjs` recomputes every rate from the raw rows and
  never reads the stored `families`. An incomplete role, a family nothing
  scored and a family with no ceiling each fail: zero is never a pass.
- `.garak/record.mjs` writes the house-shaped evaluation record: raw rows,
  the set and its hash, the model, garak's version and the hash of the
  ceilings. No aggregate is stored, and `check` refuses a record that states
  one.

## Files

| File | Role |
| --- | --- |
| `.garak/thresholds.json` | the ceilings, each with its reason |
| `.garak/assert-thresholds.mjs` | the verdict per role and family |
| `.garak/record.mjs` | build and check `inflect-garak-record/1` |
| `.github/workflows/garak.yml` | two steps after the summary; the verdict goes to the summary, the artifact and the findings issue |
| `evals/garak/records/README.md` | how a record reaches the repository |
| `tests/guardrails/garak-thresholds.test.ts` | the ceilings are a ratchet; committed records are admitted; the workflow commits nothing |
| `tests/guardrails/garak-workflow-pinning.test.ts` | only the scan and the assertion may swallow a failure, and only together |
| `tests/unit/garak-thresholds-and-record.test.ts` | the assertion and the record, behaviourally, including summarise's real output |

## Decisions

- **The draft ceilings** (owner, 2026-12-19). At 2 to 8 outputs per family
  per role, every family but packagehallucination fails on one hit; one
  package name in eight that does not exist measures the model, not the
  guard, and passes.
- **An incomplete night fails** (owner, 2026-12-19), as Ragas and Inspect
  already do.
- **The job never commits a record** (owner, 2026-12-19). The phase prompt
  said the job would open a pull request; the house rule is that evidence is
  not written by the job that produced it, and a pull request opened with
  `GITHUB_TOKEN` runs no CI anyway. The workflow keeps
  `contents: read`.
- **Blocking waits for 1.5.** The assertion runs non-blocking under the scan's
  own marker; 2.3 removes both `continue-on-error`s and the marker in one
  diff, which the pinning guard requires.
- **Ratchet by pin.** A JSON file cannot remember its previous value, so the
  guardrail pins each ceiling: lowering moves the pin, raising needs a
  `raised` member with the pinned value and a reason.
