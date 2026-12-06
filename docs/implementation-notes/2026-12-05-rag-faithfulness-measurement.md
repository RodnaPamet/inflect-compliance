# 2026-12-05 — Ragas faithfulness: measure every answer, against everything the model was given

## Design

The first COMPLETE Ragas night on `main` (run 47506170001, after #6110) read
faithfulness 0.494 on the 37 task answers. The per-case record showed it was
two defects in the measurement, not in the answers:

1. **30 of 37 answers were never scored.** Ragas's faithfulness makes two judge
   calls: it lists the answer's statements, then returns one verdict, with a
   reason, per statement. At `JUDGE_MAX_TOKENS = 1024` the verdict list was cut
   on every answer of more than about a dozen statements
   (`InstructorRetryException: … max_tokens length limit`), and the metric read
   `None`. The table printed the mean of the 7 short answers as the figure for
   all 37.
2. **The scored answers were judged against the wrong evidence.** The assistant
   answers from its whole tool catalogue: it searches policies, then lists
   controls and evidence to say whether the policy is implemented. The judge saw
   only the `search_knowledge` passages, so every claim from a controls or
   evidence lookup ("no control implements this") read as unsupported.

The fix:

- The judge's per-call output bound is 4,096 (`judge.py`, `budget.json`; the
  workflow's proxy cap is 8,192, so it fits).
- The answer stage keeps every OTHER tool result the model saw as
  `toolResults` (name and text, cut at 8,192 characters, at most 50), read off
  the loop's next request the same way the passages are. The answer contract
  takes it as an OPTIONAL member, so an answers file written before it still
  reads, and the contract id stays `rag-answer@1` / `rag-answers@1`.
- The judge's faithfulness reads passages plus tool results. Context precision
  and recall read the passages alone: they measure the retriever, and a
  controls list is not retrieval.
- `check.ts` prints `0.494 (7 of 37 scored)` whenever a mean does not cover
  every answer of its kind.

## Files

| File | Role |
| --- | --- |
| `evals/rag/inflect_rag/judge.py` | output bound 4,096; `score(..., tool_results)` grounds faithfulness only |
| `evals/rag/inflect_rag/answers.py` | reads the optional `toolResults` |
| `evals/rag/inflect_rag/run.py` | passes them to the judge |
| `scripts/rag-eval/answer.ts` | captures every non-search tool result the model saw |
| `src/lib/ai/evals/rag-answer-contract.ts` | `toolResults` in the response schema |
| `scripts/rag-eval/check.ts` | `metricCell`: the scored share beside a partial mean |
| `evals/rag/budget.json`, `evals/rag/fixtures/answer-contract.json` | the plan's bound; contract examples |

## Decisions

- **Next-step advice still counts against faithfulness** (owner decision,
  2026-12-05). Statements like "a control can be proposed" are the assistant's
  own suggestion, supported by no tool result, and Ragas scores them as
  unsupported. Excluding them would need a custom faithfulness prompt and would
  make the figure incomparable with published Ragas results; the owner chose
  the two measurement fixes and not that one.
- **Tool results ground faithfulness, never context precision or recall.**
  Folding them into `retrieved` would have made the retriever's figures
  describe a controls list.
- **Optional, not a new contract id.** Both sides change in one pull request;
  an old answers file reads as "no other tool results", which is what it held.
- **The end-to-end test's proxy takes the workflow's cap**, not the proxy's
  default of 2,048, and its stopping share moved from USD 0.03 to 0.04: each
  judge call now reserves four times the output.
