# 2026-12-14 — CRM issued invoice balances and status facts (P07.3b)

## Design

P07.3's second half: "Import balances with timestamp and source. Separate
issued, delivered, unpaid, partial, paid, void and disputed dimensions.
Protect corrections with an audit trail." CRM.md asks for the same through
the provider's closing operations ("Keep the last confirmed observation on an
outage") and its rule for the screen ("Display freshness instead of silently
substituting zeros").

```
finance (crm.finance_review)
  │
  ├─ POST …/intents/:id/balance/refresh   { commandId }
  │     tx: the intent is LINKED, its effective link came from a connection
  │     read the book's closing operations   (no transaction open)
  │     unreadable / other currency / other amount → audited, nothing written
  │     tx: lock intent ─ same effective link ─ room left
  │         CrmInvoiceBalanceObservation (CONNECTION_READ, source time = read)
  │
  ├─ POST …/intents/:id/balance/checks    { commandId, unpaid, sourceTimestamp,
  │                                         correctsObservationId?, correctionCode?, note? }
  │     tx: lock intent ─ LINKED ─ room left
  │         CrmInvoiceBalanceObservation (FINANCE_CHECK), a correction naming
  │         the check it replaces; ENTERED_IN_ERROR states no figures
  │
  └─ POST …/intents/:id/facts             { commandId, kind, code, occurredAt?,
                                            externalReference?, retractsFactId?, note? }
        tx: lock intent ─ LINKED ─ room left ─ factRefusal
            CrmInvoiceStatusFact (DELIVERED, VOIDED, DISPUTE_OPENED,
            DISPUTE_CLOSED, RETRACTED)

GET …/intents/:id  → status.dimensions  (every reader of the intent)
                     status.history     (finance only)
```

The dimensions are computed by one pure function (`invoiceDimensions` in
`src/lib/crm/invoice-status.ts`) over the intent's status, its effective
invoice reference and the two tables' rows, so the finance sheet can read the
same rules the server applies. Payment is the latest live observation by the
time its source states, then by when it was recorded; delivery, void and
dispute are the last live fact of their kind.

The €4,800 sequence the hardening names reads as: the book's closing answer
with €4,800 unpaid (UNPAID), then €3,000 unpaid after €1,800 (PARTIAL, €1,800
settled), then nothing unpaid after €3,000 more (PAID), then €3,000 unpaid
again when the second payment is reversed (PARTIAL). Each is a row of its own
with its time; none of it touches the attempt, the link or the book.

## Files

| File | Role |
|---|---|
| `prisma/migrations/20261214080000_crm_invoice_status` | Both tables, CHECKs on their shapes, written-once triggers, grants, RLS with CRM's module visibility |
| `src/lib/crm/invoice-status.ts` | Sources, codes, the dimensions, staleness, which rows still count, which fact is refused |
| `src/lib/crm/accounting/{contract,nula}.ts` | The closing read also counts the book's closing operations |
| `src/app-layer/usecases/crm/invoice-status-view.ts` | The bounded read of both tables and the views the intent's detail carries |
| `src/app-layer/usecases/crm/invoice-status.ts` | Reading the book, finance's checks and corrections, status facts and retractions |
| `src/app-layer/usecases/crm/invoice-intents.ts` | `status` and `can.refreshBalance` / `recordBalance` / `recordFact` in the detail |
| `src/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/{balance/refresh,balance/checks,facts}/route.ts` | The routes, each a literal `requirePermission('crm.finance_review', …)` with a strict body |

## Decisions

- **Separate facts, not a status column.** The provider's API keeps issuing,
  emailing, reminders, payment and matching apart (evidence E11), and the
  phase lists seven dimensions. One column would have to rank "paid" against
  "disputed" against "void"; separate facts never have to.
- **A failed or contradicting read writes nothing.** Recording it as an
  observation would let a zero or another invoice's figures decide the
  dimension. It is audited with its reason, and the last reading stands and
  turns stale on its own time.
- **The source time of a book read is the read.** Nula's closing answer
  carries no time of its own, so the observation states when CRM read it. A
  finance check states the time its books show, and may not be in the future.
- **Corrections and retractions are new rows.** Both tables are written once;
  a correction names the observation it replaces and a retraction the fact it
  withdraws, so the history shows what was believed and when. Only finance's
  own checks are corrected: a book read is replaced by the next read.
- **Only the effective reference counts.** A superseded reference's rows stay
  visible in the history and decide nothing, so replacing a wrongly typed
  reference cannot carry another invoice's balance onto the new one.
- **The history is bounded.** 500 observations and 500 facts per intent; a
  write past that is refused rather than read partially, so a dimension is
  never decided from a truncated history.
- **The operations are counted, not interpreted.** What each closing
  operation means (units, offsets, reversals, timestamps) is an accountant's
  question in CRM.md; the count is kept so a later reading can be compared.
