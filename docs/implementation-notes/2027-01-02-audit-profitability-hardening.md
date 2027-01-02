# 2027-01-02 — Whether a margin adds up, and how it is written (Infleqt Audit 8H)

**Commit:** see the pull request for #6267.

## Design

**What a run keeps.** The margin statement already reads every sales line once, into `costed`.
Beside the revenue (after VAT) and the cost (its own, else from purchases) it now keeps each
line's value as filed (`valueSql` of the sales kind, the same expression the import summed) and
its own cost, and adds them up into `figures.filed`: lines, lines with a value and its sum, lines
with an own cost and its sum. `MarginFiled` is optional on `MarginFigures`: a run made before this
has none, and its formula version is unchanged, because nothing it already stored moved.

**Reconciliation at read time.** `reconcileMargin` (`lib/audit-inventory/margin-reconcile.ts`,
pure) gives five checks:

| Check | This margin | Held to |
| --- | --- | --- |
| LINES | `filed.lines` | `AuditDataset.rowsStored` |
| REVENUE | `filed.valueLines`, `filed.value` | `rowsStored − valueMissingRows`, `valueTotal` |
| OWN_COST | `filed.ownCostLines`, `filed.ownCost` | `rowsStored − costMissingRows`, `costValueTotal` |
| PERIODS | the periods' lines, revenue and cost | the whole |
| GROUPS | the groups' and the other groups' | the whole |

Amounts are compared in whole millionths (`toMillionths`), never as text. The three file checks are
NOT_CHECKED with a reason for a run made before (`MADE_BEFORE`), a run of chosen groups
(`SOME_GROUPS`) and a file whose record is gone (`FILE_GONE`); the two inner ones are always made.
The overall state is DIFFERS if any check differs, so NOT_CHECKED never hides a difference.
`toMarginSummaries` reads the files' totals in one query for every run of a list, so the list
can mark a margin that does not reconcile.

**One way of writing a figure.** `marginText(locale)` (`lib/audit-inventory/margin-text.ts`)
writes an amount to the cent and a rate to a tenth, from the decimal text, with `Intl` reading the
string as an exact decimal, and names a period. The page (`useMarginWords`) and the PDF
(`sayers`) both call it; the workbook holds numbers, with its rate cell from the same
`marginPercent`. The rules are written for users in
`docs/user/how-to/audit-firm/work-out-margins.md` (English and Bulgarian).

**Where it is said.** The run page's Reconciliation section (`MarginReconciliation.tsx`), a
"Does not reconcile" mark on the list, a Reconciliation sheet and a Summary row in the workbook,
and a Reconciliation section after the whole in the PDF.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/repositories/AuditInventoryMarginSql.ts` | Keeps each line's value as filed and its own cost, and their sums |
| `src/lib/audit-inventory/margin.ts` | `MarginFiled` on the stored figures |
| `src/lib/audit-inventory/margin-reconcile.ts` | The five checks |
| `src/lib/audit-inventory/margin-text.ts` | How a figure is written, for the page, the workbook and the PDF |
| `src/app-layer/repositories/AuditInventoryReadRepository.ts` | `totalsOf`: the files' totals in one query |
| `src/app-layer/services/audit-inventory-margin-runs.ts` | `reconciled` on the view and the summaries |
| `src/app-layer/usecases/audit-inventory-margin-export.ts`, `-print.ts` | The Reconciliation sheet, Summary row and PDF section |
| `src/app/t/[tenantSlug]/(app)/audits/profitability/…` | The page section and the list's mark |
| `tests/inventory-volume/margin.test.ts` | A margin over a million sales lines, timed |
| `docs/user/guide/comply/margin*.md`, `docs/user/how-to/audit-firm/work-out-margins.md` | Help, with the currency and rounding rules |

## Decisions

- **Revenue is held to the file as filed, not after VAT.** The import sums each line's value as the
  client filed it; the margin's revenue has VAT divided out per line and rounded per line, so no
  sum of it can equal the file's total exactly. Keeping the value as filed beside it is the only
  comparison that can be exact, and it proves what matters: every line was read, once, with the
  value the import read.
- **Computed when read, not stored.** The file's totals never change (the dataset is frozen), and a
  run's figures never change, so storing the answer would add a column and a write for nothing.
  Reading it each time also reconciles a run against a file corrected out of band, which the test
  does by stepping past the freeze.
- **A run of chosen groups is not held to the file.** It reads only those groups' lines, so the
  file's totals are not its totals; saying NOT_CHECKED is honest, and its periods and groups are
  still held to its whole.
- **Tested with a fake difference of one millionth.** The integration test moves the file's total
  by 0.000001 and expects DIFFERS; the page shows both sides to the cent, so the difference can be
  invisible there while the state still says it.

## Measured

`JEST_INVENTORY_VOLUME=1 npm run test:inventory-volume -- margin`, on a development container
(one Postgres, fsync off), 1,000,000 sales lines of 200,000 products in 40 groups over 12 months,
a quarter without their own cost, and 1,000,000 purchase-cost lines:

| What | Time |
| --- | --- |
| Load and add up the sales | 141 s |
| Load and add up the purchase costs | 140 s |
| A margin by month, with its exceptions | 30 s |
| Every page read (list, run, products, a group, each exception) | 12–47 ms |
| The Excel file | 9.2 s |
| The PDF | 0.4 s |

The margin reconciled (MATCH) at that size. No page came near the 2-second budget.
