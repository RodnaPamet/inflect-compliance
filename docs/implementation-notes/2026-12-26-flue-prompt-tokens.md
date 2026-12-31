# 2026-12-26 — Flue's decision rows count the whole prompt

## What was wrong

The first model comparison (`2026-12-26-model-comparison.md`, run 51958792727)
asked the decision log what each engine's pass had used. Over 45 model calls on
Flue it answered 138 tokens in. The same runs had been charged 287,156.

Flue's runtime turns Anthropic's prompt caching on and reports a prompt in
three parts: read from the cache, written to it, and neither. The rows took the
last part as `tokensIn`. On a cached conversation that is two or three tokens.

What it touched: `AiDecisionLog.tokensIn` for Flue, and so the Art 12 record's
token count, the decision log page, the Agent 365 telemetry export, the
behaviour detector's `tokens`, and the spend that the weekly Inspect run and
garak measure from the log. What it did not: a run's own charge
(`WorkflowRun.costTokens`) came from the provider's total, so token caps, card
ceilings and monthly budgets were right throughout. The Tool Runner and Managed
Agents already counted all three parts.

## Decisions

- **`tokensIn` is the whole prompt**, on every engine (`flue/prompt-tokens.ts`).
  A test holds the sum of a run's rows equal to what the run was charged.
- **Old rows stay as they are.** The log is append-only by trigger. A Flue row
  written before this change understates `tokensIn`; the run's `costTokens` is
  the figure to use for that time.
- **The behaviour detector does not judge `tokens` across the change.** An
  agent's first corrected day would read many times its usual, high enough to
  latch its breaker where a workspace turned that on, for doing what it always
  did, and an anomalous day never enters the baseline, so it would read so
  every day until a person accepted it. `tokens` drives nothing until it has
  fourteen days from `TOKENS_COUNTED_WHOLE_FROM`. The other seven features
  judge as before. The date is set a day or two after the release it ships in;
  if that slips past it, move it.
- **The comparison prices what the runs were charged** where the log counted
  less, so its committed record reads correctly: about USD 10.05 at list, not
  the 8.80 its own job printed. The record itself is as the run made it.
- **garak's plan for one agent run** (`.garak/budget.json`, 4,397 tokens in) was
  measured from the short rows. Its next run measures more; at 34 agent runs it
  stays well inside its USD 5 share, and the plan is worth re-measuring then.

## Not verified

The record names the application build `git:750166b58`, the branch commit the
approved run was started from. Squashed, that commit is not on main; its
content is what pull request 6835 merged.
