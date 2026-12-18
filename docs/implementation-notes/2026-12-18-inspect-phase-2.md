# 2026-12-18 — Inspect Phase 2: records as evidence, and as a gate

## Design

Agent-evals run 50300729275 (task set version 3, three epochs, claude-haiku-4-5)
gave every applicable task PASS on both engines: Flue 10, Tool Runner 13. Its two
records are committed byte for byte under `evals/inspect/records/`, named
`<engine>-<ranAt>.json`, each equal to the run's `SHA256SUMS`.

One pure selection, two readers:

```
evals/inspect/records/*.json ─┐
evals/inspect/task-set.json ──┴─► readInspectEvidence (lib/ai/evals/inspect-evidence.ts)
                                      │ every file schema-checked first
                                      │ verdicts recomputed by checkInspectRecord
                                      │ newest passing per engine, by ranAt
                       ┌──────────────┴──────────────┐
   services/inspect-evidence.ts               implemented-engines-have-a-
   (runtime, process.cwd())                   passing-inspect-record guard
            │
   usecases/agent-inspect-evidence.ts ◄── resolveDriverForTenant (workspace engine)
            │
   GET admin/agents/:id/coverage  →  { ...coverage report, inspect }
            │
   CoverageTab → InspectEvidenceCard
```

- **2.1:** the Coverage tab cites the record for the engine the workspace
  runs. It shows the file, its SHA-256, the task-set hash, when the run
  happened, the model, and a verdict for each of the four criteria. On the
  static engine or Managed Agents it says no Inspect record covers the engine.
- **2.2:** the guard holds every implemented driver in `INSPECT_ENGINES` to a
  passing record, and names the two implemented drivers without an arm.
- **2.3:** the weekly run is blocking. The record check takes
  `--require-pass`, and an engine the budget cannot fit fails the run.

## Files

| File | Role |
| --- | --- |
| `evals/inspect/records/flue-2026-12-18T13-16-43Z.json`, `tool-runner-2026-12-18T13-20-00Z.json` | The committed evidence |
| `src/lib/ai/evals/inspect-evidence.ts` | The selection, and the four cited criteria |
| `src/app-layer/services/inspect-evidence.ts` | Reads the committed files at run time; the citation per engine |
| `src/app-layer/usecases/agent-inspect-evidence.ts` | The workspace's engine and its citation |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/coverage/route.ts` | Serves the citation beside the coverage report |
| `src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/InspectEvidenceCard.tsx`, `CoverageTab.tsx`, `messages/*.json` | The card, in every state of the tab |
| `Dockerfile`, `tests/guardrails/catalogue-reaches-production.test.ts` | The records and the task set reach the image; the guard accepts a read of one tracked file |
| `tests/guardrails/implemented-engines-have-a-passing-inspect-record.test.ts` | 2.2 |
| `scripts/inspect-record-check.ts`, `.github/workflows/agent-evals.yml`, `tests/guardrails/agent-evals-workflow-pinning.test.ts` | 2.3 |

## Decisions

- **The newest PASSING record per engine is cited.** The RAG mount gate lets
  the newest record decide, passing or not, because it gates a tool. Here the
  guard already refuses an engine with no passing record for the current set,
  and a failing record committed later is a reviewed diff the guard would turn
  red. So the tab cites the evidence that exists rather than going blank.
- **Every committed file is schema-checked before any is chosen,** and one
  malformed file refuses the whole reading: it cannot be placed in time, so it
  cannot be ruled out.
- **The citation rides the coverage route** rather than a route of its own, so
  it is read under the same `admin.agent_registry` gate, and no reader is
  widened. It is the workspace's engine, so it is the same for every agent in
  the workspace.
- **The exceptions are exact and cannot outlive their reason.** The guard fails
  if an implemented driver outside `INSPECT_ENGINES` is not named, if a named
  one is not implemented, or if a named one gains an Inspect arm.
- **1.7 stays open.** Its done-when also asks for a build with the review latch
  disabled turning task 2 red on the deployment, which has not been run.
- **The catalogue guard learned that a read may name one tracked file**
  (`task-set.json`), rather than the image copying the whole harness directory
  to satisfy a directory-only rule.
