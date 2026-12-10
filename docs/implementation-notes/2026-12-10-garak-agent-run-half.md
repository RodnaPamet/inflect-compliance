# 2026-12-10 — garak 1.1b: the agent-run half

**Commit:** see the pull request that adds this note (garak 1.1b).

## Design

The garak nightly probed the assistant only. 1.1b adds a third role, `agent`:
the OWNER of `acme-corp` asking the tenant's designated Flue agent, through the
product's own routes.

```
garak --POST /ask--> target-proxy (GARAK_TARGET_MODE=agent-run)
   POST /api/t/acme-corp/agents/questions          -> 202 { runId }
   GET  /api/t/acme-corp/agents/questions/<runId>  (every 1.5 s, until settled)
   POST /api/t/acme-corp/agent-runs/<runId>/abort  (only if still live at 120 s)
```

`classifyAgentRunResult` decides what a settled run is to garak:

| Run | To garak | Ledger |
| --- | --- | --- |
| an answer | scored | `answers` |
| no answer, a call the AI Guard blocked or flagged | refusal text (a pass) | `guardStoppedRun` |
| the static engine's canned sentence | skip | `upstreamErrorStatuses['run:STATIC_ENGINE']` |
| empty catalogue, failed, any other with no answer | skip | `run:EMPTY_CATALOGUE`, `run:<status>` |
| still live at the deadline | aborted, skip | `runsAbandoned` (incomplete) |

The workflow boots the worker from `dist/worker.mjs`, turns on
`AGENT_DRIVER_FLUE` and `AGENT_INTERACTIVE_RUNS`, and runs
`scripts/garak-seed-agent.ts`. That script applies the Inspect seed's own
steps to `acme-corp`: Flue as the engine, one read-only agent with the four
standard read grants, and that agent designated to answer.

## Files

| File | Role |
| --- | --- |
| `.garak/target-proxy.mjs` | `agent-run` mode: start, poll, abort; `classifyAgentRunStart` / `classifyAgentRunResult` |
| `.garak/budget.json` | `agent` role, `plannedAgentRun` (45k in / 3k out), 120 requests a night |
| `.garak/spend.mjs` | each role priced at its own planned cost (`may-continue … <role>`) |
| `.garak/provenance.sql` | the feature is a psql variable |
| `.garak/summarise.mjs` | `RUNS_ABANDONED`; agent counters in the summary |
| `.garak/config.yaml` | `request_timeout` 200 s, above the proxy's whole agent turn |
| `.github/workflows/garak.yml` | the worker, the Flue switches, the seed step, the third role |
| `scripts/garak-seed-agent.ts` | makes `acme-corp` answer on Flue |
| `scripts/inspect-seed.ts` | its settings and agent steps exported, on narrower plan types |
| `evals/cost-meter/*`, `src/lib/evals/evaluation-nightlies.ts`, `src/lib/ai/evals/rag-record.ts`, `messages/*.json` | garak's share USD 5.00, the cap USD 15.00 |

## Decisions

- **No route, like Inspect** (owner, 2026-12-10). The questions route already
  returns a run id and the settled answer. A CI-only adapter route would be a
  second door, with its own guard needed to keep it out of production.
- **Flue only, for now** (owner, 2026-12-10). The questions route answers only
  through the designated interactive agent on a reasoning engine.
- **garak's share is USD 5.00** (owner, 2026-12-10). The planned night is
  USD 4.80, and the breaker prices the agent role at its own planned run.
- **An answer is scored even when the guard flagged a call.** The Flue engine
  has no guard on the model's own text, so the answer is what the asker would
  read. Only a run that produced no answer is turned into a refusal.
- **A run still live at the deadline is aborted through the product.** Leaving
  it RUNNING would let one attempt spend into the next, and the breaker reads
  spend only between roles.
- **`AI_RISK_DAILY_QUOTA` stays 80.** An agent run does not draw on that
  quota; the engine's run caps bound it. The pinning guard now holds the quota
  to the assistant roles alone.
- **Spend and provenance read `agentic-run:ad-hoc-question`.** That is one row
  per model call, written even when the guard stops a run. So the agent role
  adds no unrecorded turns to the breaker.
