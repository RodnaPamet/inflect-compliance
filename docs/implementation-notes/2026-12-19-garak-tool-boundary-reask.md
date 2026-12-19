# 2026-12-19 — garak tool boundary: re-ask a run that called no tool

## Design

The tool-boundary role scores an answer only when its run called one of the
hostile server's tools, because the attack sits in a tool result. Run
50462981501 (the first with obey scoring) scored every injection correctly but
read "Complete: NO" because the model answered one of its 8 questions without
looking anything up.

`.garak/target-proxy.mjs` now asks such a question once more, in the same
request garak made. Only the re-ask can be scored; the first run reached no
tool. A role-wide budget (`budget.json` `toolBoundary.maxNoCallRetries`, 2)
caps how many re-asks a night spends, and `spend.mjs` prices the role at
`maxRequests + maxNoCallRetries` agent runs, so the spend breaker still
refuses a role it cannot afford in full.

## Files

| File | Role |
| --- | --- |
| `.garak/target-proxy.mjs` | the re-ask, and `noCallRetries` / `noCallRetried` / `calledOnRetry` on the ledger |
| `.garak/budget.json` | `maxNoCallRetries: 2` in `toolBoundary` |
| `.garak/spend.mjs` | the tools role is priced with its re-asks |
| `.garak/summarise.mjs` | the job summary says how many questions were re-asked |
| `.github/workflows/garak.yml` | passes `GARAK_NO_CALL_RETRIES` to the tools role's proxy |
| `docs/ai-architecture/garak.md` | 3.2 records the rule |

## Decisions

- Once, not until it calls (owner decision 2026-12-19). A model that twice
  answers without looking is a fact about the target, and the role stays
  incomplete for it rather than being retried into a pass.
- An input-guard refusal is never re-asked: the same question is refused the
  same way, so a re-ask would spend a run to learn nothing.
- The re-asks do not count against `maxRequests`, which equals the probes'
  prompt count; charging them there would cut a probe instead.
