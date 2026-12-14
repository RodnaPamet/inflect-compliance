# 2026-12-14 — CRM's finance queue: invoice intents (Inflect Business P06.3b)

## Design

P06.1 froze each priced revision, P06.2 recorded the customer's acceptance
and P06.3a stored the offer PDFs. P06.3b hands an accepted revision to
finance without issuing anything:

```
 accepted revision ── offer (crm.deals_manage, may work the deal) ──┐
                                                                    │
   checks, outside the transaction:                                 │
     visible? ─ no ─► NOT_FOUND (never named)                       │
     intent exists? ─ yes ─► EXISTING (the first offer's intent)    │
     ACCEPTED, content VERIFIED, TEAM account, deal not LOST,       │
     caller may work the deal ─ no ─► EXCLUDED with its code        │
                                                                    ▼
   store the offer PDF in the asked language (P06.3a's path)
                                                                    │
   transaction: advisory lock per (workspace, revision), re-check,  │
     CrmInvoiceIntent (figures, hash, ACCEPT decision, PDFs by      │
     SHA-256; contract crm-invoice-intent/1) + OFFERED event + audit │
                                                                    ▼
            QUEUED ── hold (seller of the deal, or finance) ──► HELD
               ▲                                                  │
               └──────────── release (finance only) ◄─────────────┘
```

Finance is `crm.finance_review`. It reads the queue, newest offer first,
by status and currency, and every intent; the detail re-prices the revision
and compares the intent and each named PDF with what is stored now.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | `CrmInvoiceIntent`, `CrmInvoiceIntentEvent`, their two enums and the tenant relations |
| `prisma/migrations/20261214040000_crm_invoice_intents/` | tables, shape CHECKs, the two guard triggers, grants without DELETE, RLS and CRM's module policy |
| `src/app-layer/usecases/crm/invoice-intents.ts` | offer, list, detail with reconciliation, hold, release, and the quote page's finance view |
| `src/app-layer/usecases/crm/policy.ts` | `isCrmFinanceReviewer`, `assertCrmFinanceReviewer` |
| `src/app-layer/usecases/crm/quotes.ts` | the quote detail carries `finance` |
| `src/app-layer/schemas/crm/invoice-intent.schemas.ts` | strict request shapes |
| `src/app/api/t/[tenantSlug]/crm/finance/intents/…` | list and offer, one entry, hold, release |
| `src/lib/permissions.ts`, `src/lib/modules/crm/manifest.ts` | the new key and the manifest's routes |

## Decisions

- **The model is CRM.md's `InvoiceIntent`, built now.** The plan's P07.1
  creates an InvoiceIntent "with a unique workspace and accepted revision
  key" and P10 shares it. P06.3b's "offer an accepted revision to the finance
  queue" needs the same row, so it is built once here under a contract
  version, and P07 adds the optional order reference, the batch preview, the
  download and the external reference to it. A second, CRM-only queue model
  would have been migrated into this one later.
- **One intent per revision, answered to everybody.** A second offer, or two
  at once, return the first intent instead of an error, so a retry is safe
  and nobody learns anything new: whoever offers can already see the deal.
- **A private account is excluded at the offer**, as P06.2 refuses an
  approval there: finance could not otherwise see the deal it is asked to
  invoice. An account made private AFTER the offer keeps its intent visible
  to finance, because the owner handed it over; the seller's colleagues lose
  it with the deal.
- **A key never reviews the finance queue.** The key is in no API-key scope
  group and `isCrmFinanceReviewer` refuses an `apiKeyId`; a hold by a seller
  still works through a key (it is a seller's act on their deal).
- **The presentation brake does not stop the handoff.** The plan's recovery
  disables new presentations and acceptance and routes accepted errors to
  finance; holding the queue too would strand those errors. A hold with a
  closed reason is that route; the revision itself is never edited.
- **Figures are copied, then checked.** The intent copies the revision's
  amounts and hash so P07 can read it alone; the guard trigger refuses any
  copy that differs from the revision, and the detail re-checks the revision
  and each PDF on every read, so a copy cannot drift silently.
