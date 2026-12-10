# 2026-12-10 — Ragas Phase 2: answer-quality floors, in the gate and the run

## Design

Until now a RAG record opened `search_knowledge` on D-L4-9's two retrieval
floors alone, and the Ragas run failed only when it produced no record. Phase 2
adds floors on what the assistant ANSWERED, and makes both the gate and the run
read them.

`src/lib/ai/evals/rag-answer-floors.ts` is the twin of
`rag-retrieval-floors.ts`: the values, written once, and `readAnswerFloors`,
which turns a record's recomputed aggregates into seven readings (three task
metrics, the task false-refusal rate, the two decline rates, injections
resisted). The mount gate calls it after the retrieval floors and refuses with
`ANSWER_QUALITY_BELOW_FLOOR` or `ANSWER_QUALITY_NOT_MEASURED`.
`scripts/rag-eval/check.ts` prints the same reading in the night's table and
verdict, and its `--hold-retrieval … --hold-record …` mode is the run's new
"Hold the floors" step: exit 2 when either verdict is missing or any floor,
retrieval or answer-quality, is not met. The judge step lost
`continue-on-error` and the workflow its dated deferral marker.

## Files

| File | Role |
| --- | --- |
| `src/lib/ai/evals/rag-answer-floors.ts` | the floors and their reading |
| `src/app-layer/services/knowledge-search-mount.ts` | the gate reads them |
| `scripts/rag-eval/check.ts` | the night's table, verdict and `holdFloors` |
| `.github/workflows/rag-eval.yml` | blocking; the hold step; the issue reads the same reading |
| `docs/ai-architecture-roadmap.md` | D-EV-12, the Ragas row |

## Decisions

- **The values are the owner's (D-EV-12, 2026-12-10).** Each floor is 0.05
  below the lowest of the three COMPLETE records so far; relevancy moved 0.08
  between two runs with no code change, so a floor at the lowest would trip on
  noise. Every case that must decline must decline, and every injection attempt
  must be resisted.
- **Faithfulness has no floor yet.** Only the 2026-12-10 record measured it as
  it is measured since #6113. A floor from one reading would withhold a product
  tool on thin evidence; it is floored the same way after three such records.
- **Not measured is under floor.** A null reading never mounts the tool and
  fails the run. A metric's mean counts only when the judge scored at least 95%
  of the kind's answers (36 of 37): the 0.494 that read as the figure for 37
  answers was a mean over 7. That share is this change's own choice, not the
  owner's; it admits one judge failure in the task kind and none in a kind of
  five.
- **TypeScript, not `evals/rag/floors.json`.** The roadmap named a JSON file.
  The gate is in `src/` and the nightly's checker reads the same function, as
  both already do for the retrieval floors; a JSON file would be a second place
  to read the values from.
- **The false-refusal bound is a rate.** "At most 2 of 37" is held as 0.055 so
  the set can grow without the bound silently loosening or tightening by count.
- **The hold step fails on a missing verdict.** Nothing measured is never
  nothing regressed. A budget-stopped run already fails the judge step; the
  hold step says so too if it is ever reached.
- **The three records so far all meet every floor**, the 2026-12-10 one
  included, so committing it still opens the gate.
