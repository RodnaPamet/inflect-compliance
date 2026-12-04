# 2026-12-04 — Document parsing Phase 3: the nightly parse-fidelity eval

**Commit:** see the pull request that adds this note (ragflow.md 3.1–3.4).

## Design

```
schedule 03:10 UTC / dispatch
  └─ .github/workflows/parse-fidelity.yml (the Phase 0 workflow, now nightly)
       start production's docling container by digest (service.ts)
       run.ts measure    → record inflect-parse-fidelity/2 (raw counts)
       run.ts summarize  → checkParseFidelityRecord: strict schema, recompute
       run.ts floors     → floorGate(D-L4-12 floors, marker date from this file)
                             miss before 2027-01-04: ::warning::, green
                             miss after it / no marker: ::error::, red
       run.ts stage      → commit/evals/parse/records/<day>-<revision>.json
       holds-nothing, offline boot (unchanged)
       auto-issue        → one open issue, commented on a miss or a failure
```

The record moved into the app's evals module beside the RAG record
(`src/lib/ai/evals/parse-record.ts`): the set by hash, the parser by
`backendRevision` (the same string the knowledge index puts in its chunker
revision, `deploymentParserRevision()`) and image digest, the day it was
measured, and raw counts per document. `scripts/parse-fidelity/score.ts` keeps
the scoring and the summary and re-exports the record API, so the scripts and
their tests kept one import.

Phase 3.3 needed no new code: Phase 2 already returned each table as one
Markdown chunk with `location` (page, section path, `kind: 'table'`) and a
citation, and `search_knowledge` results pass `runGuardedTool` on every engine
and the assistant. A test now holds both halves on the real guard.

## Files

| File | Role |
| --- | --- |
| `.github/workflows/parse-fidelity.yml` | Schedule, `issues: write`, the dated marker, the floors and stage steps, the auto-issue |
| `src/lib/ai/evals/parse-record.ts` | Record schema `/2`, recompute, floors, `checkParseFidelityRecord`, the committed file name |
| `scripts/parse-fidelity/score.ts` | Scoring and summary; the deferral parser and `floorGate` |
| `scripts/parse-fidelity/run.ts` | `measure` writes `/2`; new `floors` and `stage` commands |
| `tests/guardrails/parse-eval-workflow-pinning.test.ts` | The marker against the real clock (90 days at most), the floors step reading this file, no `continue-on-error`, no Jest |
| `tests/unit/parse-fidelity.test.ts` | Workflow shape, the gate on fixed clocks, the record check |
| `tests/unit/parse-fidelity-records.test.ts` | Re-reads every committed record under `evals/parse/records/` |
| `tests/unit/knowledge-search-tool.test.ts` | 3.3: a table passage's Markdown, page, section and citation reach the model; an injected cell trips the latch |

## Decisions

- **One workflow, not two.** The Prompt names `parse-eval.yml`; the existing
  `Parse fidelity` workflow already ran production's container by digest
  through the seam with the holds-nothing test, so a second file would have
  duplicated it. The schedule, the gate and the issue were added to it.
- **The deferral lives in the date, read by the job itself.** The floors step
  reads `PARSE-EVAL-NON-BLOCKING-UNTIL:` from the workflow file and decides
  warn or fail, so the job turns red the day after the date even if the marker
  is left behind; the guard turns CI red the same day, so it is removed. No
  `continue-on-error` anywhere: the guard refuses one.
- **2027-01-04, 30 days.** The floors already pass (run 47301098525: 97.7 /
  99.2 / 96.6% against 95 / 90 / 80), so the window only has to absorb a
  regression in the first nights. The owner can move it; the guard caps it at
  90 days ahead.
- **Not on the evaluations switch.** garak, Ragas and Inspect are switched in
  the product because each spends a model budget. This job spends nothing and
  holds no secret; a new switch key would need a migration widening the
  `EvalNightlySwitch_nightly_known` CHECK and a card entry, which is the
  owner's call. It runs ungated and says why in its header.
- **Format `/2`.** `/1` named neither the parser revision nor the time; no `/1`
  record was ever committed, so the check accepts `/2` only.
- **A record is committed by a person.** The job stages it in the artifact
  under `commit/`; it never pushes (`contents: read`).
