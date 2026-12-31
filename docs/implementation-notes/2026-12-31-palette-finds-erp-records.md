# 2026-12-31 — The command palette finds ERP's records

**Commit:** `feat(search): find ERP's items, orders, accounts and assets in the command palette`

## Design

ERP had no search to join with (#6957), so it gets one for the palette alone:
`quickSearchErp`, answered by `GET /erp/search/quick` as a `ModuleSearchAnswer`, five hits per
kind. The kinds are the records that have a page a link can open: items, sales orders, purchase
orders, ledger accounts and fixed assets.

ERP is read by two desks with a key each. The route admits either, and the usecase runs only
the groups of the desks the caller reads. `MODULE_SEARCH_PERMISSION` therefore holds a list of
keys per module, any one of which makes the palette ask.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/erp/search.ts` | The search |
| `src/app/api/t/[tenantSlug]/erp/search/quick/route.ts` | The palette's route |
| `src/lib/search/module-search.ts` | The provider, its keys, `meta.cut` |
| `src/components/command-palette/ModuleSearchResults.tsx` | The line that says more match |

## Decisions

- **A customer's or a supplier's name finds their orders.** Neither has a page in ERP. The order
  lists already show the name to the same readers, so nothing new is shown.
- **The name is joined to the order, not read first.** Reading matching customers up to a cap
  would drop orders silently for a common word. The join gives the newest orders of all of them.
- **What is typed whole comes first.** Each kind is read twice, exact and then containing, so a
  short code is not pushed past the fifth row by longer ones that hold it.
- **LIKE wildcards are escaped.** Prisma's `contains` and insensitive `equals` send `%` and `_`
  as wildcards, and stock codes carry `_`.
- **A cut is a line, not a link.** ERP has no search page to send people to.
- **Left out:** invoices and bills (no page), journals (only a number), and employees, pay, the
  bank and payments (private).
- **No index.** Over 100,000 items, or 100,000 orders of 20,000 customers, each query took under
  90 ms.
