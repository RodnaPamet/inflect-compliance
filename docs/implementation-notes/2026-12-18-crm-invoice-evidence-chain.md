# 2026-12-18 — CRM invoice evidence chain (roadmap F5, first gate)

**Commit:** see the branch `claude/inflect-invoice-evidence-chain`

## Design

A read-only "Evidence chain" sheet on the CRM finance page answers one question: which finance
entries has finance taken whose record has a gap? Owner decisions of 2026-12-18: the thresholds
below, finance reviewers only (`crm.finance_review`, a person), no switch, and nothing written.

```
FinanceQueueClient ── "Evidence chain" ──▶ EvidenceChainSheet
                                              │ GET /api/t/:slug/crm/finance/evidence-chain
                                              ▼   (literal requirePermission('crm.finance_review'))
usecases/crm/invoice-evidence-chain.ts  ── six reads, one past each cap ──▶  lib/crm/invoice-evidence-chain.ts
   assertCrmFinanceReviewer                                                     evidenceChainVerdict (pure)
```

- **Population:** intents HANDED_OFF, ISSUING, LINKED, IN_REVIEW. QUEUED and HELD are outside: the
  chain begins when finance takes an entry, and before that the queue itself is the record.
- **Gaps (closed list):** `ATTEMPT_UNRESOLVED` (an attempt whose `effectiveAttemptState` is UNKNOWN,
  at once), `IN_REVIEW_OPEN` (a reference in review; aged, never time-gated), `HANDED_OFF_NO_LINK`
  (≥ 14 days from the HANDED_OFF event, no effective reference), `LINKED_NO_RECORD` (≥ 7 days from the
  effective reference's `recordedAt`, with no live balance observation and no live status fact, read
  with the standing's own `liveObservations` / `liveFacts`).
- **Verdicts:** `NOT_ASSESSED` (empty population, never "no gaps"), `INCOMPLETE` (a read past its cap:
  the cut reads named, no entry listed), `COMPLETE` (the count assessed, the gaps, counts per code).
- **Reads:** intents in the chain; their HANDED_OFF events, EFFECTIVE / IN_REVIEW references and
  DISPATCHING / UNKNOWN attempts; the observations and facts of the references old enough to be a
  LINKED_NO_RECORD gap. Every read is tenant-led on an existing index. Twelve statements per call
  (the six reads plus the gate and the transaction's own), the same at two population sizes.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/invoice-evidence-chain.ts` | Pure rules: population, codes, thresholds, caps, verdict |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts` | The gate and the six reads; adds the printed quote reference |
| `src/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route.ts` | GET, `crm.finance_review` |
| `src/app/t/[tenantSlug]/(app)/crm/finance/EvidenceChainSheet.tsx` | The sheet; a gap opens its entry (`?intent=<id>`) |
| `src/app/t/[tenantSlug]/(app)/crm/finance/FinanceQueueClient.tsx` | The toolbar button |
| `src/lib/modules/crm/manifest.ts`, `public/openapi.json` | The route declared |
| `messages/en.json`, `messages/bg.json` | `modules.crm.finance.evidenceChain` |

## Decisions

- **Revision reconciliation is not a gap here.** `reconcileWith` needs every revision re-priced from
  its lines (up to 100 each, decrypted) and every stored PDF. Over the whole chain that caps the
  population low enough (a few hundred) that a working finance team's history passes it in months,
  after which the sheet would read INCOMPLETE for good. Handoff and issuing already refuse an entry
  that does not reconcile, and each entry's sheet shows the reconciliation read now.
- **Caps are generous, and a cut is honest.** 2,000 entries, 5,000 references and attempts, 20,000
  observations and facts. Observations and facts are read only for references past the 7-day line,
  since a younger reference cannot be a gap. A cut read is INCOMPLETE rather than a partial list,
  because the unread row could be the one that closes a gap.
- **The handoff clock is the HANDED_OFF event**, as decided; `issuerLockedAt` is used only when no
  event was read (it is set by the same step, so it is the same instant in practice).
- **CRM code cannot import `services/reach` or the F1′ projection** (module boundaries), so the F1′
  rules (empty is NOT_ASSESSED, one past each cap, a cut lists nothing) are restated in the CRM core
  rather than shared.
- **The oracle is independent.** The integration test works each entry's gaps out from
  `getCrmInvoiceIntent` (its events, links, attempts and the standing's dimensions), never from the
  chain's reads or core, and requires zero mismatches at the real instant and fifteen days later.
