# 2026-12-25 — The ERP home reads the books

## Design

The ERP module's home (`/t/:slug/erp`) totalled the invented trial balance of
Inflect Business P01.3, written before ERP had a ledger. It now shows what the
company has posted.

`getErpOverview` (`usecases/erp/overview.ts`) picks the book the general ledger
opens on (the newest open one, else the newest) and totals the ledger's own
`getErpTrialBalance` over every period of that book. The page shows, per
currency, how many accounts carry postings, the debit and credit turnover, and
whether the two agree.

Where there is nothing to total, the page says which of these it is and shows
no number: no book, no period, nothing posted, a book with more accounts than
one trial balance holds, or a reader without `erp_accounting.view`.

The sample "Accounting" page, its API route (`GET erp/accounting`), its usecase
and its fixtures served the same invented rows and are removed.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/erp/overview.ts` | The home's figures, from the trial balance |
| `src/app/t/[tenantSlug]/(app)/erp/{page,ErpOverview}.tsx` | The page and its empty states |
| `src/lib/modules/erp/manifest.ts`, `src/lib/nav/page-segregation.ts` | The sample page and API leave the module |
| `docs/inflect-business/legacy-access-baseline.tsv` | Their two rows leave the archive |

## Decisions

- **One source of figures.** The home adds nothing up itself. It reads the
  trial balance the ledger shows, so the two cannot disagree.
- **Missing is not zero.** An empty book shows a sentence and no totals.
- **One book at a time, with the others counted.** Adding several books
  together would be a consolidation, which has rules of its own.
- **Currencies stay apart.** A book that spans the 2026 changeover has BGN and
  EUR postings, and neither is converted.
- **The sample page is deleted, not kept behind a label.** The general ledger
  already shows the true trial balance, and a page of made-up rows beside it is
  a trap once ERP is switched on for a customer.
