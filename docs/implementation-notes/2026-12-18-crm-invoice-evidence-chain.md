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
usecases/crm/invoice-evidence-chain.ts  ── a count + eight reads ──▶  lib/crm/invoice-evidence-chain.ts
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
- **Assessed** is COUNTED by the database (one GROUP BY on status over the chain's four statuses),
  never read row by row, so it stays exact however large the history grows.
- **Reads are bounded by the work outstanding, never by history** (revised after review, same day):
  1. the population counted by status;
  2. HANDED_OFF entries with no effective reference; the workspace's attempts in DISPATCHING or
     UNKNOWN (`[tenantId, state, dispatchedAt]`); its references IN_REVIEW; and the LINKED entries'
     effective references recorded at or before now − 7 days that carry NO observation and NO fact,
     or carry a correction or a retraction (Prisma relation filters `balanceObservations` /
     `statusFacts` on the reference, each on `[tenantId, linkId]`);
  3. the handoff events of round 2's entries, the entries round 2 names (by id, for display), and the
     observations and facts of round 2's references, judged by `liveObservations` / `liveFacts`.
  Nine reads, fifteen statements per call (the reads plus the gate and the transaction's own),
  the same at two population sizes. ISSUING and IN_REVIEW entries are not read as such: each is a
  gap only through an unknown attempt or a reference in review, which are read workspace-wide, so
  neither depends on any entry cap. No `[tenantId, state]` index was added for the reference reads:
  they are tenant-led on `[tenantId, intentId, state]`, and the sets read are small by construction.
- **Why leaving out a reference with records and no correction is EXACT.** An observation is dead
  only when another corrects it or it is a withdrawal; a fact only when another retracts it or it is a
  retraction. The CHECKs `CrmInvoiceBalanceObservation_shape` (a withdrawal, ENTERED_IN_ERROR with no
  figures, is exactly a correction) and `CrmInvoiceStatusFact_shape` (RETRACTED exactly when it names
  the fact it retracts) mean that on a reference with no correction and no retraction row every row is
  live. Such a reference has a live record and cannot become a gap again until a correction or a
  retraction is added, which puts it back in the read. The core still checks every rule on the rows
  it is given, so the filter only narrows what is read.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/invoice-evidence-chain.ts` | Pure rules: population, codes, thresholds, caps, verdict |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts` | The gate, the count and the eight row reads; adds the printed quote reference |
| `src/app/api/t/[tenantSlug]/crm/finance/evidence-chain/route.ts` | GET, `crm.finance_review` |
| `src/app/t/[tenantSlug]/(app)/crm/finance/EvidenceChainSheet.tsx` | The sheet; a gap opens its entry (`?intent=<id>`) |
| `src/app/t/[tenantSlug]/(app)/crm/finance/FinanceQueueClient.tsx` | The toolbar button |
| `src/lib/modules/crm/manifest.ts`, `public/openapi.json` | The route declared |
| `messages/en.json`, `messages/bg.json` | `modules.crm.finance.evidenceChain` |

## Decisions

- **Revision reconciliation is reconciled for in-flight entries only** (revised by the second gate,
  `2026-12-18-crm-evidence-reconcile.md`). This first build left it out: `reconcileWith` re-prices a
  revision from its lines (up to 100 each, decrypted) and checks every stored PDF, and doing that for
  every entry in the chain is a read that grows with history. The second gate does it for the entries
  still in flight (HANDED_OFF, ISSUING, IN_REVIEW), at most 200, as `REVISION_NOT_RECONCILED`. LINKED
  entries are not re-priced: their invoice is issued, and re-pricing every issued invoice is exactly the
  history read this gate refuses. Each entry's sheet still shows the reconciliation read now.
- **The first build read history and was revised.** It read every LINKED entry (cap 2,000) and every
  observation of their references (cap 20,000), so a workspace invoicing a few dozen times a week
  would have read INCOMPLETE for good within about a year. The database now filters each read to the
  work outstanding; the integration test fills the history (six settled invoices with refreshes and
  facts) under caps of four and two and still reads COMPLETE, and reverting the filter turns it red.
- **A cut is honest.** A cut read is INCOMPLETE rather than a partial list, because the unread row
  could be the one that closes a gap.
- **The handoff clock is the HANDED_OFF event**, as decided; `issuerLockedAt` is used only when no
  event was read (it is set by the same step, so it is the same instant in practice).
- **CRM code cannot import `services/reach` or the F1′ projection** (module boundaries), so the F1′
  rules (empty is NOT_ASSESSED, one past each cap, a cut lists nothing) are restated in the CRM core
  rather than shared.
- **The oracle is independent.** The integration test works each entry's gaps out from
  `getCrmInvoiceIntent` (its events, links, attempts and the standing's dimensions), never from the
  chain's reads or core, and requires zero mismatches at the real instant and fifteen days later.
