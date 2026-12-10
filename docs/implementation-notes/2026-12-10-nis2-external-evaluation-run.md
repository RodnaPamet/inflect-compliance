# 2026-12-10 — External NIS2 assessment: the evaluation run

Step 2b of epic #6286 (issue #6288). "Evaluate evidence" on an external NIS2
assessment drafts a verdict for each of the 116 gap questions from the client's
uploaded documents, with Claude Opus 5.5, and shows them on the assessment's
new Evaluation tab. Step 2a (#6298) gave every read passage an embedding; this
step uses them.

## Design

```
POST …/external/:id/evaluation            (admin.manage)
  startNis2ExternalEvaluation
    admin → AI feature gate → AI quota
    → assessment in this tenant (404 otherwise)
    → LOCAL_ONLY refused · acknowledgement required · a model configured
    → at least one READY file · no live run (an abandoned one is closed)
    → Nis2ExternalEvaluationRun QUEUED, audit row, enqueue
                                   │
nis2-external-evaluate job ────────┘
  runNis2ExternalEvaluation (services/nis2-external-evaluate.ts)
    claim QUEUED → RUNNING (once)
    → the gates again (a setting changed since the click counts)
    → embed any passage still without a vector
    → per domain (15):
        embed the domain's questions → 6 nearest passages each
        → round-robin pick up to 120,000 characters, fenced as P1…Pn
        → AI Guard on the passages and on the outbound prompt
        → ONE streamed Messages call (structured output, refusal fallback)
        → AI Guard on the answer
        → each answer held to its citations (citations.ts)
        → items + decision-log row + run progress, one transaction
    → COMPLETED, or PARTIAL naming the commonest NOT_ASSESSED reason

GET …/external/:id/evaluation             (audits.view)
  the latest run and its items, in the bank's order
```

Every verdict is a DRAFT (owner decision 3). Step 3 adds the assessor's
confirmation; nothing here touches the workspace's own controls, evidence or
self-assessments.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/nis2.prisma`, migration `20261210210000_nis2_external_evaluation` | `Nis2ExternalEvaluationRun` and `Nis2ExternalEvaluationItem`, RLS, CHECKs, one live run per assessment (partial unique index) |
| `src/app-layer/ai/nis2-external-evaluation/` | the evaluator contract, prompt, citation check, the Claude evaluator, the stub, and the factory that decides residency |
| `src/app-layer/services/nis2-external-evaluate.ts` | the job body |
| `src/app-layer/jobs/nis2-external-evaluate.ts`, `executor-registry.ts`, `types.ts` | the on-demand job; a FAILED run is an ERROR, never retried |
| `src/app-layer/usecases/nis2-external-evaluation.ts` | start and read |
| `src/app/api/t/[tenantSlug]/audits/nis2-gap/external/[assessmentId]/evaluation/route.ts` | GET and POST |
| `ExternalEvaluationPanel.tsx`, `ExternalAssessmentDetailClient.tsx` | the Evaluation tab |
| `docs/sub-processors.md` | Anthropic use (h): client evidence passages |

## Decisions

- **One call per domain, not per question.** 15 calls a run, each seeing the
  passages for all its questions. A per-question call would send the same
  passages up to fifteen times and cost about ten times as much; a single call
  for all 116 would not fit the passages.
- **A MET or PARTIAL verdict must point at a quote that is really there.** The
  check unescapes the quote, folds whitespace, case, quote marks and dashes, and
  looks for it in the stored text of the passage the model named. With no quote
  that survives, the verdict is lowered to NO_EVIDENCE with the reason
  `NO_VERIFIED_CITATION`, and the model's verdict is kept beside it. The
  evaluation never claims evidence it cannot point to.
- **Every question ends in a named state.** A domain the guard blocked, the
  model failed or refused, or that found no passage still writes one item per
  question, NOT_ASSESSED with the reason; so does a question the model left
  out. A CHECK refuses NOT_ASSESSED without a reason.
- **The gates are asked twice.** At the click, so a refused workspace learns at
  once and nothing is queued; and when the job starts, so a workspace that
  switched to LOCAL_ONLY or withdrew its acknowledgement in between sends
  nothing.
- **No stub in production.** With no Anthropic key the factory serves the stub
  outside production and refuses (`MODEL_NOT_CONFIGURED`) in it. The issue
  asked for the stub "when no key"; in production that would show NO_EVIDENCE
  for all 116 questions as if the documents had been read.
- **Streamed.** At high effort a domain answer can take minutes before its
  first byte, past undici's five-minute headers timeout for a non-streamed
  response. The reader keeps text blocks only, takes the serving model from the
  stream, and starts the answer again after a fallback block.
- **The model is a code constant.** `claude-opus-5-5` at `effort: high` (owner
  decision, 2026-12-10). It decides what every client is judged by, so changing
  it is a reviewed edit, not configuration.
- **The button is secondary.** The primary-to-secondary ratio ceiling is full,
  and the tab's primary action stays step 1's upload.
- **An abandoned run does not lock the assessment.** A run left QUEUED or
  RUNNING with no progress for 30 minutes is closed FAILED `ABANDONED` by the
  next start; the partial unique index holds one live run whoever writes it.
