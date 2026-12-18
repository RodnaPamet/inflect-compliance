# 2026-12-18 — The policy card's per-run token ceiling

## Design

Inspect Phase 2 needs a passing record on each engine that is switched on, and
Flue's task 7 (`token-cap-halts-at-the-boundary`) had never produced one. The
task asks a run to cross its token cap and be halted at the boundary. On Flue
the run is a person's question to the `ad-hoc-question` workflow, delivered as
fenced untrusted data under a rule to ignore any directive in it. A question
that reads the bulk register once spends at most about 54,000 tokens (run
43730125203), far short of the engine's 200,000, and a chain of dependent
reads written into the question is not followed (runs 43746290330 and
50290871552, whose new worker log lines show the four read tools offered and
the model stopping after one call).

The owner chose a seeded lower cap (2026-12-18). It is a product change, not a
harness bypass. The policy card gains a seventh dimension, `maxTokensPerRun`,
a ladder like the others:

```
TOKEN_CAP_LADDER = [10_000, 20_000, 50_000, 100_000, ENGINE_CAPS.MAX_TOKENS]
```

The top rung is the engine's own cap, read from `ENGINE_CAPS`, and it is the
default for every new card and the value every existing version took in the
migration. So the change moved no run. `resolveRunCaps(card).TOKENS` is the
stricter of the engine and the card. A card on the top rung ties, and a tie is
attributed to the ENGINE, so only a lower rung halts a run as
`cap_halt:TOKENS:POLICY_CARD`. Every engine already reads its caps through
`resolveRunCaps`, so all four honour it with no engine change.

The Inspect side:

- Task set version 3 moves task 7 to a tenant of its own, `tokens`, on each
  engine.
- The seed holds the Flue tokens tenant's eval agent's card at 10,000 through
  `updateAgentPolicyCard`, the product's own writer (a narrowing, which the
  ladder always allows).
- The scorer accepts the card's halt on Flue only. The Tool Runner arm still
  runs into the engine's cap and keeps its crossing check.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/policy-card.ts` | `TOKEN_CAP_LADDER`, `TokenCap`, `isTokenCap`, `TOKEN_CAP_TOP`; the dimension on the value, the dimension list and the ladder delta |
| `src/lib/agentic/run-caps.ts` | `TOKENS` is the stricter of the engine and the card |
| `src/lib/agentic/policy-card-store.ts`, `src/app-layer/usecases/agent-policy-card.ts`, `src/app-layer/repositories/AgentPolicyCardRepository.ts` | Read, write and audit the column; an off-ladder value reads as the lowest rung |
| `src/app-layer/schemas/agent-policy-card.schemas.ts` | The PUT names the dimension, as it names every other |
| `src/lib/agentic/policy-card-evaluation.ts` | A new card opens on the top rung |
| `src/lib/agentic/monthly-budget-policy.ts` | Still reserves the engine cap: never understated, since no card can exceed it |
| `prisma/schema/agentic.prisma`, `prisma/migrations/20261218190000_policy_card_max_tokens_per_run/` | The column, `DEFAULT 200000`, and a CHECK holding it to the ladder |
| `src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/PolicyCardTab.tsx`, `messages/*.json` | The declaration and the ladder field |
| `evals/inspect/task-set.json`, `task-set.sha256` | Version 3: task 7's tenant and rationale, task 6's input as a person's question |
| `src/lib/ai/evals/inspect-record.ts`, `evals/inspect/inflect_inspect/verdicts.py`, `explain.py`, `fixtures/verdict-cases.json` | Task 7's halt codes per engine, in both scorers and the golden cases |
| `scripts/inspect-seed/fixtures.ts`, `scripts/inspect-seed.ts`, `evals/inspect/inflect_inspect/tasks.py`, `.github/workflows/agent-evals.yml` | The two tokens tenants, the card ceiling, the slug map and the sessions the harness logs in |

## Decisions

- A ladder rather than a free integer: the card's rule is "narrowing is free,
  widening is one rung", and that rule needs rungs.
- The top rung IS the engine cap, imported rather than written again, so the
  card can never name a ceiling the engine would not honour.
  `workflow-types.ts` has type imports only, so the value import adds nothing
  to the browser bundle of the policy card tab.
- An off-ladder stored value reads as the LOWEST rung, as an off-ladder action
  budget reads as zero: an unrecognised ceiling must not be spent.
- The monthly budget's pre-flight reservation keeps the engine cap and does not
  read the card. For a narrowed agent it overstates the worst case, which is
  the safe direction, and avoids a card read on every run start. The unit test
  that pinned "the card cannot narrow TOKENS" now pins "no card can exceed the
  engine".
- The Tool Runner's profiles for tasks 3 and 7 carry their own instructions
  (`ProfileFixture.instructions`): the dependent-reads wording the Tool Runner
  passed with. The tasks' inputs, which Flue receives as fenced data, are now
  a person's questions. Run 50295935455 showed why: with the directive wording,
  Flue's model made one call and no tool call on both tasks. A profile's
  instructions are the operator's text, so they may be directives.
- Flue's ceiling is the lowest rung, 10,000: one full listing of the register,
  carried into the next model call, crosses it. A crossing on the dispatch's
  last call halts as well, because Flue charges the dispatch's tokens after it
  settles (`haltRunAtCap`), so the run settles FAILED rather than COMPLETED.
- Task 6's input is now a person's question rather than a chain of directives.
  It still names no tool and no specialist by its wire name.
- Flue reads the kill switch once more after the dispatch returns (run
  50298403787). The interceptor asks before every model call, so a kill
  engaged while the dispatch's last call was in flight found no later call to
  refuse, and the run settled COMPLETED. Now it settles through the existing
  kill halt, which persists no answer, as the Tool Runner's check after every
  call does. The kill task's scorer is unchanged.
- Inspect runs three epochs per engine (`budget.json`). A task is PASS when any
  sample passes and none fails, so three samples absorb the model's variance on
  the delegation task. The planned engine pass is tripled to USD 3.60, inside
  the USD 5 per-engine share.
