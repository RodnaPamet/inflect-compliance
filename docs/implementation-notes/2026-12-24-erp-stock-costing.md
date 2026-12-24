# 2026-12-24 — ERP stock costing, the month close and SAF-T stock figures (Inflect Business P26.1, P26.2)

**Commit:** see the pull request that adds this note.

## Design

P25 keeps quantities. P26 gives them a value, and posts it.

```
ErpStockMovementLine ──▶ run (book lock, a page at a time) ──▶ ErpValueEntry + lines that sum to zero
        ErpBill ────────▶        │                                    │ erp_value_entry_apply
ErpCostAdjustment ──────▶        ▼                                    ▼
                          ErpCostHold (cannot be valued yet)    ErpValuePool, ErpCostLayer
                                                                      │ one ErpValueBatch per day
                                                                      ▼
                                                               postErpSourceEvent (INVENTORY)
```

- A **pool** is one item in one warehouse of one company's books. It holds a
  quantity in millionths and a value in euro cents.
- A **value entry** is one change of a pool, written once, with account lines
  that sum to zero. The pool is written by the entry's trigger, never by code.
- A **hold** is a movement line, or an opening quantity, that has no value yet:
  no cost, no policy, a closed month, or a value too large. Nothing guesses.
- An **adjustment** is what a person states and another approves: a stated
  cost, a late cost, a write-down, a write-up, or settling goods no bill will
  come for.
- A **batch** is a day's entries posted as one journal.

A run is started by a person holding `erp_accounting.accounting_manage`. Every
step is its own transaction under the book's lock, the one the ledger takes,
and reads again where it stands. It may stop anywhere, two may be asked for at
once, and the next one carries on.

The month close reads the same entries. `close/sources/inventory.ts` puts goods
on hand beside the inventory accounts, and goods received and not billed beside
theirs, so a gap in one never hides in the other. It lists what still waits as
blockers. `erp_period_stock_costed` refuses a close for any writer while
something in the month is not valued or not posted.

The SAF-T file for stock on demand reads the entries too, through
`saft/stock-ledger-source.ts`. It is ready only when every month it covers was
closed with live stock figures.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/erp-costing.prisma`, `prisma/migrations/20261227100000_erp_stock_costing/` | Seventeen tables with their policies, CHECKs and triggers |
| `src/lib/erp/costing/{engine,run,bills,reconciliation,contract}.ts` | Pure rules: average, oldest first, returns, undoing, bills, late costs |
| `src/lib/erp/costing-brake.ts` | The two brakes |
| `src/app-layer/usecases/erp/costing/` | Set-up, the run, adjustments, batches, reads, reconciliation |
| `src/app-layer/usecases/erp/close/sources/inventory.ts`, `close/stock-costed.ts` | The month's stock reading and its blockers |
| `src/lib/erp/saft/stock.ts`, `src/app-layer/usecases/erp/saft/stock-ledger-source.ts` | The SAF-T stock source |
| `src/app/api/t/[tenantSlug]/erp/{books/[bookId]/stock-costing,stock-costing}/` | Twenty-eight route files over them and the export |
| `src/app/t/[tenantSlug]/(app)/erp/{stock-value,stock-reconciliation}/` | The two pages |

## Decisions

- **History is never costed again.** Entries are valued in the order the
  journal recorded them. A late invoice changes what is left and cost of
  sales, never an entry already written.
- **An entry's day is the day it happened, unless that month is closed.** Then
  it is the first open day, and the entry is marked `late`.
- **A return comes back at what it left at**, not at today's average.
- **A warehouse belongs to one company's books, once and for good.** Stock
  that was there before is an opening with no cost until a person states one.
  Goods are not transferred between two companies' warehouses: that is a sale.
- **A bill keeps its own journal.** The run then clears its expense account
  against goods received and not billed. A bill whose journal is reversed gets
  both back, in a new entry.
- **A policy names a class of items or everything else.** The narrower one
  wins from its first day, whichever was approved later. The inventory account
  of a class never changes once something is valued.
- **A stock journal is not reversed by hand** (`ERP_JOURNAL_KEPT_BY_STOCK`).
  Stock is corrected in stock, and the value follows.
- **Values are for people who may see the books.** Somebody who only handles
  goods reads no value anywhere.
- **The close has its own trigger.** `erp_period_needs_close_run` is replaced
  by the payroll phase, so P26 adds a trigger beside it and does not touch it.
- **The first month with live figures is the one the first warehouse joined
  in.** An earlier month keeps the balance a person states.

## Limits

- Euro only. A receipt from an order in another currency needs a stated cost.
- Stock is valued by item and warehouse, never by lot.
- A value past the integer range of euro cents waits as `VALUE_TOO_LARGE`, and
  nothing in the product resolves it.
- A price difference on goods that were opening stock stays on the bill's
  expense account. So does the credit of a reversed bill until its replacement.
- Goods received without an order cannot be settled from the page.
- The SAF-T file is refused for a period in which a warehouse joined part way.
- Reading a month's figures was not timed over a long history.

The review is in `2026-12-24-erp-stock-costing-hardening-review.md`, the export
in `2026-12-24-erp-stock-evidence-export.md`.
