# 2026-12-31 — An invoice ERP also issued blocks a second one

**Commit:** `feat(crm): block a second invoice while ERP has issued one for the entry`

## Design

Owner decision, 31 December 2026: when ERP issues an invoice for a CRM finance entry that CRM
cannot apply, issuing that entry's invoice through the accounting connection is blocked until
finance settles it or ERP voids the invoice, and the ERP invoice is named to finance.

Before this, ERP's answer to an entry being issued, in review or held was one audit row. The
entry stayed issuable, so a refused attempt could be repeated and the customer got two invoices.

```
ERP answers ──▶ applyCrmInvoiceIssued (entry's row lock)
                 ├─ the entry can take it        ─▶ link / review, as before
                 └─ it cannot (or figures differ) ─▶ CrmInvoiceErpNotice, unsettled
                                                        │  blocks: attempt, release, typed number
                          ERP voids it ────────────────▶├─ settled ERP_VOIDED
                          finance settles it ──────────▶└─ settled with a code
```

The block is asked twice: by `assertNoOpenErpInvoice` in each usecase, under the same row lock
ERP's answer takes, and by a trigger on each of the three tables a second invoice would start in.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270406100000_crm_invoice_erp_notice/` | The table, its guard, the three blocking triggers, and the event, link and fact rules widened |
| `src/lib/crm/invoice-erp-notice.ts` | Which choice finance may make, pure |
| `src/app-layer/usecases/crm/invoice-erp-notices.ts` | Finance settles it; ERP's invoice taken onto an entry |
| `src/app-layer/usecases/crm/invoice-erp-notice-view.ts` | The view, and the one question every path asks |
| `src/app-layer/usecases/crm/invoice-issued.ts` | Records the row; a void settles it |
| `src/lib/crm/invoice-evidence-chain.ts` | The gap `ERP_ALSO_ISSUED` |

## Decisions

- **A table of its own, not a reference in review.** A reference IN_REVIEW on an entry being
  issued would make the attempt's own success fail (an entry cannot be LINKED with a review
  open), and an entry has one review at a time while ERP may issue two documents.
- **The codes are text under a CHECK, not enum values.** One deploy is enough: the build before
  this one never reads the table.
- **An entry held because the figures differ gets a row too.** Without it, releasing the hold
  was the way to a second invoice.
- **There is no "ERP will void it" choice.** The block is right until the void arrives, and the
  void ends it. A choice would have lifted the block on a promise.
- **OTHER lifts the block and changes nothing else.** It needs a written reason. It is the only
  choice where a second invoice may follow.
- **The handoff needs no new exclusion.** A blocked entry is never queued: a held one is already
  left out, and it cannot be released.
- **Old answers are not back-filled.** The audit row does not say whether the entry was put right
  since. ERP does not tell CRM twice: it answers when it issues and when it voids. So nothing
  names those invoices. The `evidence-chain-prevalence` VM check counts them, and the entries
  still held for ERP's figures with no row. Only a delivery of the same answer again (a job that
  is retried) writes the missing row.
- **ERP's invoice cannot stand while CRM is held after a restore.** The accounting book may hold an
  invoice from an attempt the restore lost. Recording that attempt again needs an entry that is
  not linked yet, so linking ERP's invoice first would leave the hold open for good. Finance can
  still choose the other two: they leave the entry as it is.
- **ERP voiding its invoice while the entry is in review is recorded.** The void is a fact about
  the reference. Finance can then only dismiss that number; confirming it is refused by the
  usecase and by the link trigger. Before, it was an audit row alone, and a void number could be
  confirmed. A void from before this change is still an audit row.
- **Recording a lost attempt again works beside an unsettled row** on an entry being issued. A held
  entry is settled and released first, because recovery never takes a held entry.
