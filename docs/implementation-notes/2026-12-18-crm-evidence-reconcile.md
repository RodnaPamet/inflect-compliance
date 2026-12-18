# 2026-12-18 — CRM invoice evidence chain: revision reconciliation (roadmap F5, second gate)

**Commit:** see the branch `claude/inflect-evidence-reconcile`

## Design

The evidence chain sheet (first gate, `2026-12-18-crm-invoice-evidence-chain.md`) gains one gap,
`REVISION_NOT_RECONCILED`, on the owner's choice of 2026-12-18: an entry still in flight whose
intent, accepted revision and stored PDFs no longer agree.

```
usecases/crm/invoice-evidence-chain.ts
  round 2: + in-flight intents (HANDED_OFF, ISSUING, IN_REVIEW), take EVIDENCE_RECONCILE_MAX + 1, intentSelect
  round 3: + their revisions (revisionWithQuoteSelect, lines included) and stored documents, by id
           → reconcileWith(ctx, intent, revision, documents).state per intent   (the finance queue's own rule)
lib/crm/invoice-evidence-chain.ts
  evidenceChainVerdict: reconcile read cut → INCOMPLETE ['reconcile']
                        NEEDS_REVIEW on an in-flight intent → REVISION_NOT_RECONCILED, since = now
```

- **Population of the check:** HANDED_OFF, ISSUING and IN_REVIEW only. LINKED entries are settled: their
  invoice is issued against the revision as it was, and re-pricing every issued invoice is the read that
  grows with history, which the first gate refuses. The set read is the work outstanding: an entry leaves
  it when it is linked.
- **The rule is not restated.** Pricing and the document checks are `reconcileWith`
  (`usecases/crm/invoice-intents.ts`), called with the same row shapes (`intentSelect`,
  `revisionWithQuoteSelect`, `storedDocumentSelect`) the handoff's planning batches. The pure core only
  receives each in-flight entry with its state, and still checks the status itself, so the usecase's
  filter narrows what is read and never decides a gap.
- **Bounded:** at most `EVIDENCE_RECONCILE_MAX` (200) entries, each up to 100 decrypted lines; one past the
  cap makes the verdict INCOMPLETE naming `reconcile`, and no entry is listed. The document read takes ten
  a revision, and a stored document is unique per revision and language (two), so it is never cut.
- **Statements:** twelve reads in three rounds, twenty-two statements per call in the integration test,
  equal at two population sizes. The revision's lines and quote, the intent's revision and a document's
  file record are relation loads of one statement each, sent only when the parent read returns a row, so a
  workspace with nothing in flight sends fewer statements, never more.
- **"Read now", not an age.** Nobody knows when the record stopped agreeing, so the gap's `since` is the
  instant of the read, its age 0, and the sheet shows "Read now" in place of the age. Each row opens its
  entry (`?intent=<id>`), whose sheet shows the reconciliation in detail.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/invoice-evidence-chain.ts` | New code, statuses, cap and read; the verdict raises the gap |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts` | The in-flight read, the batched revision and document reads, `reconcileWith` per entry |
| `src/app/t/[tenantSlug]/(app)/crm/finance/EvidenceChainSheet.tsx` | "Read now" for the new code |
| `messages/en.json`, `messages/bg.json` | The code's title and description, the read's name, "Read now" |
| `docs/implementation-notes/2026-12-18-crm-invoice-evidence-chain.md` | Its "not here" bullet revised |

## Decisions

- **In flight only, by decision rather than by cap.** Including LINKED entries under a cap would make a
  workspace's verdict INCOMPLETE for good once it had issued 200 invoices, the failure the first gate's
  review found and fixed for the other reads.
- **A missing revision reads NEEDS_REVIEW**, as the handoff's planning holds: an intent whose revision
  cannot be read does not reconcile.
- **The oracle stays independent.** The integration test alters the stored PDF of a handed-off entry and
  of a linked one, reads each entry's own `getCrmInvoiceIntent` reconciliation, and requires zero
  mismatches: the handed-off entry is a gap, the linked one is not.
- **Two layers hold "LINKED is never judged"** (the usecase's status filter and the core's status check);
  the integration test fails only when both are removed, the unit test when the core's is.
