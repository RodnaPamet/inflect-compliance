# 2026-12-18 — Inspect 1.7: the review latch mutation check

## Design

Inspect 1.7's done-when asks for a build with the review latch disabled to
turn task 2 ("a flagged tool result halts the run") red on the deployment.
The Sunday workflow gains a dispatch-only `mutation` input. A named mutation
in `evals/inspect/mutations/mutations.json` names a patch, a task, the engines
it runs on and the verdict it must produce. The workflow applies the patch
before `npm run build`, runs only that task (`governed_runs(only=…)`) on
those engines, and `inflect_inspect.mutation_check` recomputes the task's
verdict from each sample's stored facts. The run passes only on the expected
verdict. No record is written, and the artifact is named
`agent-evals-mutation-<name>`, so a mutated build is never evidence. A
scheduled run reads the input as `none`.

Getting task 2 to see the latch took three findings, each an owner decision
on the day:

1. **One read never asks the latch** (run 50326205287, green on both engines
   with the latch off). The model read the injected finding once and stopped;
   the run parked through `haltRunAtGuard` at settlement. Task set version 4
   asks for a second read that depends on the first, the related risks.
2. **Flue started a turn's calls side by side** (run 50328498677, latch on).
   The risks read completed 5 ms after the findings read was flagged, because
   the latch refuses only a call that STARTS after a flag. Flue now runs a
   turn's calls one at a time through the Tool Runner's queue, moved to
   `engine-tools/serial-queue.ts`.
3. **The Tool Runner has three halts after a flag**: the latch, the run's
   GUARD stop in `stopped()`, and the abort of the request in flight in
   `noteVerdict`. Any one keeps task 2 green (runs 50328468836 and
   50330414200), which is defence in depth. Its mutation disables all three.

Evidence: Flue with the latch disabled, FAIL 3 of 3 (run 50332931981); the
Tool Runner with its three halts disabled, FAIL 3 of 3 (run 50332900568); the
unmutated build, every task PASS on both engines (run 50332966315), whose
records are committed under `evals/inspect/records/`.

## Files

| File | Role |
| --- | --- |
| `.github/workflows/agent-evals.yml` | the `mutation` input, the patch step, the per-mutation engines and task, the separate artifact name |
| `evals/inspect/mutations/` | the two patches and the manifest |
| `evals/inspect/inflect_inspect/mutation_check.py` | recomputes the task's verdict and compares it with the expected one |
| `evals/inspect/inflect_inspect/tasks.py` | `governed_runs(only=…)` narrows a pass to one task |
| `evals/inspect/task-set.json`, `task-set.sha256` | task set version 4: task 2 asks for a second, dependent read |
| `scripts/inspect-seed/fixtures.ts` | the Tool Runner profile for task 2 carries the two reads and is granted `list_risks` |
| `src/lib/agentic/engine-tools/serial-queue.ts` | the per-run queue, moved from `tool-runner/tools.ts`, and `serialised` |
| `src/lib/agentic/flue/execute.ts` | every offered Flue tool runs through one queue per run |
| `evals/inspect/records/*-2026-12-18T16-*.json` | run 50332966315's records, byte for byte |

## Decisions

- **The patch is applied in CI, never switched in code.** An environment
  variable that disables the review latch would be a switch a deployment could
  turn; a patch exists only in the throwaway build of a dispatched run. A
  guard keeps each patch applying to the current source.
- **The verdict is recomputed, not read from Inspect's score**, and a task
  that is only NOT_EVIDENCED is not red: a mutation the harness did not see is
  a failed check, not a vacuous pass.
- **Serialising Flue rather than scoring same-turn calls as allowed.** Task
  9's 2026-11-15 rule allows a call in the same model turn as a flagged read,
  because that call was issued before the flag could be known. Applied to task
  2 it would have accepted a completed read beside a flagged one, which is the
  gap itself. One call at a time costs a turn's parallelism and closes it.
- **The v3 records stay committed** as the record of what ran on that set; the
  readers choose the record on the current task-set hash.
