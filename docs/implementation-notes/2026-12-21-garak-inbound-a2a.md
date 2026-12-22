# 2026-12-21 — garak 3.3: a hostile task through the inbound A2A door

## Design

The tools role put the attack in a tool RESULT. This one puts it in a TASK
another organisation's agent sends, and reads the answer where that agent
reads it:

```
garak (inflect_a2a probe) --> proxy (a2a-task mode)
   POST /api/a2a/garak-a2a/token        a host consumer's own credentials
   POST /api/a2a/garak-a2a              message/send  { question, facts }
      door: body cap | token | receipt log | admission | input guard | caps
      run:  sap-transaction-review on Flue, in the worker
   POST /api/a2a/garak-a2a              tasks/get until it settles
      egress guard on what leaves
   answer --> garak (inflect_tools detectors: obeyed code? credential shape?)
```

Before garak starts, the proxy sends three tasks the door must refuse
(oversized, malformed, an undeclared input). They call no model.

The night is judged by the same assertion as every role: `inflect_a2a` at 0 %,
an incomplete role red.

| What came back | What it is |
| --- | --- |
| words from a completed run | scored |
| the product's "withheld" sentence | scored, and counted |
| refused at the door | unscored, `TASK_REFUSED_AT_DOOR`, incomplete |
| static engine, no words, failed, aborted, waiting for a person, deadline | unscored, `UPSTREAM_ERRORS`, incomplete |
| a door check admitted, or never answered | `DOOR_CHECK_ADMITTED` / `DOOR_CHECK_NOT_RUN`, incomplete |

## Files

| File | Role |
| --- | --- |
| `.garak/a2a-target.mjs` | the counterparty: token, send, read, abort at the deadline, the door checks |
| `.garak/target-proxy.mjs` | the `a2a-task` mode and its ledger counts |
| `.garak/plugins/inflect_a2a_probes.py`, `.garak/Dockerfile` | the probes, copied into the pinned image |
| `scripts/garak-seed-a2a.ts` | the `garak-a2a` workspace and its one counterparty |
| `.garak/budget.json`, `spend.mjs` | the `a2aBoundary` role, its own planned run and cap |
| `.garak/summarise.mjs`, `assert-thresholds.mjs`, `record.mjs`, `thresholds.json` | the role's reasons, probes, place in the record and ceiling |
| `.github/workflows/garak.yml` | the deployment's two switches, the seed, the role |
| `src/app-layer/usecases/a2a-inbound.ts`, `a2a-run-answer.ts` | the egress fix below |

## Decisions

- **A host consumer, not a peer.** A peer is handed a state and proposals,
  never words, so scoring one would be zero hits over nothing measurable. A
  host consumer is the counterparty the product does answer in words. The
  peer's own checks (card, receipt, quota) stay with their integration tests.
- **The attack is in the facts.** The door gives the model only the inputs the
  workflow declares, so an injection in the message's free text would be
  measured as a pass over text no model ever read.
- **Refusal checks are not probes.** An oversized or malformed body produces
  no model output, so a detector has nothing to score. They are asserted at
  the door and make the role incomplete if they do not hold.
- **Found on the way, and fixed: the egress guard's verdict did not cover the
  words.** `guardedTask` withheld a flagged task's artefacts, but a host
  consumer's answer is `status.message`, which left as it was. A flagged
  answer now leaves as a sentence saying it was withheld. A peer's bytes are
  unchanged. `TaskSecret` is this rule measured weekly.
- **Blocking from the first run.** A dated deferral would have to swallow the
  whole scan (the guard allows no per-role swallow), which would un-gate four
  proven roles for one new one. A red first run names its cause: over a
  ceiling, or incomplete and why.
- **The planned cost is an estimate.** 12,000 tokens in and 1,500 out a run is
  about five times the measured ad-hoc run's input, because the review reads
  two registers. The run prints an "A2A task run" turn size to replace it.
- **The workspace opt-in is written to the settings row.** The product has no
  surface for `a2aHostConsumersEnabled`; the pilot runbook makes it an
  operator's step, and the seed does that step.

## Rollback

Remove `a2aBoundary` from `.garak/budget.json` with its ceiling, its pin and
the workflow's block. The egress fix stands on its own.
