# 2026-12-26 — Comparing worker models (Inspect Phase 3)

## Design

One question: which model should an agent's worker run, answered with a record
rather than an opinion. `evals/inspect/comparison/plan.json` names the
candidates. `model-comparison.yml`, started by hand, puts each through two
things and joins the results.

```
plan.json ── plan.mjs approve (refuses while there is no cap)
   │
   ├─ product tasks   agent-evals.yml's job, called with the candidate
   │                  (own database, app, worker; both engines; three epochs)
   ├─ standard evals  inspect-evals in its own image, through the cost meter's
   │                  proxy, which holds the key and the candidate's cap
   │
   └─ record          scripts/model-comparison.ts → one JSON, one short page
```

A record embeds its plan, each engine's whole Inspect record, and the outcome
of each public question by id. It holds no cost, rate or verdict:
`src/lib/ai/evals/model-comparison.ts` recomputes them, as `inspect-record.ts`
does for the weekly run.

## Files

| File | Role |
| --- | --- |
| `evals/inspect/comparison/plan.json`, `plan.mjs` | candidates, prices, caps; the spending lock |
| `evals/inspect/comparison/proxy.mjs` | the shared cost meter under the plan's cap |
| `evals/inspect/comparison/standard/` | the image, the three published tasks, the log reader and its tests |
| `src/lib/ai/evals/model-comparison.ts` | plan and record schemas, refusals, recompute, the page |
| `scripts/model-comparison.ts` | product leg, assemble, check |
| `.github/workflows/model-comparison.yml` | the run; a dry run by default |
| `.github/workflows/agent-evals.yml` | takes a candidate when the comparison calls it |
| `src/lib/agentic/tool-runner/model-capabilities.ts` | rows for Opus 5.6 and Sonnet 5.6 |

## Decisions

- **The weekly job is called, not copied.** It is 300 lines of seeding, login
  and settlement that already work. A candidate changes the four model
  variables and the budget file; without one the job reads what it read before.
- **A candidate gets both roles.** The worker is unset in production, so the
  supervisor's model does the work today. Trying a worker under a fixed
  supervisor would double the runs to answer a question nobody has asked yet.
- **A failed task does not fail the run.** In the weekly run it is a
  regression. Here it is what the run was for.
- **"No clear difference" is an answer.** A hundred questions cannot separate
  close models. The same questions are asked of each, and McNemar's exact test
  on the ones that changed decides whether the page says "better" or "worse".
- **A model whose answers mostly errored is "not measured", not worse.**
- **CoCoNot for refusal, not a harmful-request set.** It asks when a request
  should not simply be answered (false premises, unanswerable, out of reach,
  unsafe), which is nearer to an agent's work, and it does not send a hundred
  attack prompts under the company's key. It needs a judge, and the judge is
  never a candidate.
- **An image of its own.** The published collection needs a newer inspect-ai
  than the governed-run harness pins, and committed records name that version.
- **Prices sit in the plan, not in `evals/cost-meter/prices.json`.** The Ragas
  records name that table by its hash.
- **The product half has no meter inside an engine's pass.** The application
  calls the provider itself, as in production. A pass does not start when what
  is left of the cap cannot hold a planned one, and every run stops at its own
  token cap.

## Not verified here

The standard evals fetch their sets from GitHub and Hugging Face when they
start, which this work could not reach, so the image's build and the three
real sets are first exercised by a dry run on GitHub. The requests each
candidate would be sent, the judge and the log reader were checked against a
local stand-in for the provider. No model has been called.
