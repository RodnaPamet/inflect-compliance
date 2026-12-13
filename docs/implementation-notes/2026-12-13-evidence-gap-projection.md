# 2026-12-13 — Evidence-gap projection (F0′ / F1′ experiment)

**Commit:** see the pull request from `claude/pensive-dirac-pp9s3j` (base `b004f9de7f`).

## Design

An experiment, not a feature. `docs/reasoning/ROADMAP.md` (the reviewed roadmap) asks one question with two
decisions in front of it: can a read-only, FORWARD projection say which controls lose their last qualifying evidence
between now and now + N days, which requirements those controls reach, and why — exactly, completely and with less
review work than the evidence-level expiry monitor? `docs/reasoning/REVIEW.md` (section "Inflect") explains why it is
forward only: links are hard-deleted and mapping strength is overwritten in place, so a past state cannot be rebuilt.

```
                      one read (cap+1, ORDER BY id)          one read, memoised for both instants
evidence qualifying ──────────────────────────────▶ evidence ──reach──▶ control   (at NOW)
        at NOW                                         ⊇      ──reach──▶ control   (at B = NOW + N)
                                                                         │
                         losing = supported at NOW − supported at B ◀────┘
                                   │
          reach(losing, [control→requirement])                 → DIRECT requirements
          reach(losing, [control→requirement, requirement→mapped requirement])
                     family collapse + ONE mapping read, window at NOW → INHERITED requirements
```

The only thing projected is the retention sweep (`jobs/retention.ts`), the one process that changes evidence over
time. An item qualifies at B when `isCoverageQualifyingEvidence(item, B)` holds AND it would not be swept by B
(`retentionUntil` is null or not before B). Nothing else is projected: no approvals, no new evidence, no review dates.

`reach(sources, layers, cap)` (`services/reach.ts`) is the reusable operation under test: a join of typed ids across
layers, an existence threshold after each layer (a frontier is a set; `support` keeps the edge count), every layer
read one past its cap with the cut held as a fact (`truncated`, `truncatedLayers`), one deterministic witness per
reached node, and a named refusal (`EMPTY_POPULATION`) for an empty source set. `memoisedLayerRead` lets the two
instants share one evidence→control read and the two requirement reaches share one control→requirement read.

`projectEvidenceGaps(ctx, { horizonDays, now?, caps? })` (`services/evidence-gap-projection.ts`) answers
`NOT_ASSESSED` (no qualifying evidence at all), `INCOMPLETE` (any read cut: the reads are named and no loss is
claimed) or `COMPLETE` (losing controls with every lapsing item as witness, and the requirements they reach with a
link — and for an inherited route a mapping edge and its strength — as witness). There is no route, no UI and no
schema change, and no coverage code path was edited.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/reach.ts` | The `reach` operation and `memoisedLayerRead`; pure apart from the reads it is handed |
| `src/app-layer/services/evidence-gap-projection.ts` | `projectEvidenceGaps`, `qualifiesAtHorizon`, the read caps |
| `src/app-layer/repositories/EvidenceGapRepository.ts` | Six bounded, `id`-ordered reads (tenant tables filtered by tenant; catalogue, requirements and mappings global) |
| `tests/unit/reach.test.ts` | Exhaustive path-count oracle on random layered graphs; cap boundary; witness validity and determinism; memo |
| `tests/integration/evidence-gap-projection.test.ts` | F0′ fixtures and every F1′ measurement against a real database |
| `docs/reasoning/ROADMAP.md`, `REVIEW.md`, `Review.csv` | The reviewed roadmap, the review it rests on, and the gate results |
| `docs/_status/doc-classification.json`, `tests/guardrails/contended-json-format.test.ts` | Two sorted classification entries (`living`, `historical`) and the key-order digest they move |

## Measurements (counted, never timed)

All on the committed fixtures (four synthetic tenants), horizon 30 days, local Postgres 16 with pgvector.

- **Correctness.** The final test runs the real `runEvidenceRetentionSweep({ now: B, tenantId })` and then
  `generateReadinessReport` at B with the clock frozen, for the three source-side frameworks. 5 controls compared,
  **0 mismatches**, 0 controls regaining support. 2 losing controls are outside the readiness population and are
  reported separately rather than compared: one is N/A (readiness excludes it), one is linked to no requirement.
  Requirement reach agrees with `computeInheritedCoverage` (target direction) and `computeCoverage` on all 12
  (requirement, control) pairs, 0 mismatches.
- **Benefit.** For the same tenant and window the expiry monitor reports **9 evidence items**; **6 controls** actually
  lose last support and reach **12 requirements**. 4 of the 9 items lead to no loss (retention exactly at B, a control
  that keeps a second item, a draft, an item on a deleted control), and 1 loss — an `expiredAt` stamp inside the
  window — is absent from the monitor's output, because the monitor scans `retentionUntil` and past `expiredAt` only.
- **Completeness.** Each of the six reads cut below its fixture size (the evidence, link and mapping reads by exactly
  one) gives `INCOMPLETE` naming the read and **no loss claim** (6 of 6); at exactly the fixture size the result is
  `COMPLETE`. The `reach` oracle: 2,778 random graphs compared, 986 of them cut, **0 false-complete**.
- **Prevalence (development statistic).** 2 of 3 assessed fixture tenants have a loss; 1 is `NOT_ASSESSED`. One author
  wrote these shapes, so the figure says nothing about production.

## Decisions

- **The horizon rule follows the sweep, not the roadmap's first wording.** "Qualifies at B if `retentionUntil > B`" was
  mutation-tested against the oracle and gives one mismatch: the sweep archives on `retentionUntil < now`, so an item
  whose retention ends exactly at B still qualifies at B. The service reuses the coverage predicate at B and adds
  only the sweep's own condition, so neither definition is copied.
- **A cut anywhere claims nothing.** A cut "now" read under-counts support and would invent losses; a cut requirement
  read would present a partial impact list as whole. The projection returns `INCOMPLETE` with the reads named rather
  than a partial answer. This throws away control-level losses when only the mapping read is cut; an experiment errs
  towards saying less.
- **One mapping read, window at NOW, for both instants.** A mapping retiring inside the window still counts at B. That
  can only over-report reach; it can never invent a control loss.
- **Applicability is not applied.** An N/A control that loses evidence is reported. Whether it should be is part of the
  "evidence gap" policy question parked for the owner (F2); the oracle therefore compares on the readiness population.
- **Reads are new, ordered and bounded, in their own repository.** The inherited-coverage loader reads mappings by
  TARGET with no `orderBy` and a hard-coded clock; this needs mappings by SOURCE, so it has its own read, ordered by
  `id`, with the clock passed in. The existing loader is untouched (fixing its order is a separate behaviour change,
  roadmap "Parked").
- **Two permissions.** The projection reads evidence and the framework graph, so it asserts both
  `assertCanReadEvidence` and `assertCanViewFrameworks` and fails closed on either.
- **The sweep oracle is tenant-scoped.** `runEvidenceRetentionSweep` is called with `tenantId` so it cannot archive
  another suite's rows in a shared test database; per tenant it is the same rule.
- **Did `reach` change a counted metric against a baseline?** Against the expiry monitor (the existing evidence-level
  surface) the review population falls from 9 items to 6 controls, with 4 false alarms removed and 1 missed loss
  added. That change comes from the control-level join plus the existence threshold, which is what `reach` implements;
  there is no earlier implementation of the same projection to compare against, so this is a benefit of the
  projection, not a measured improvement of `reach` over another join. Its other property — zero false-complete
  results on cut inputs — is new: no existing loader in this path both orders its cut and reports it.
