# 2026-12-22 — ERP stock and warehouse screens (Inflect Business P25.2c)

**Commit:** see the pull request that adds this note.

## Design

Two rail pages over the stock API of P25.1 to P25.3. Neither adds a rule, a
table or a write; every act is a route that already existed.

- **Stock (`erp/inventory`)** is the office's page. One route with seven views
  (`?view=`), each loaded on its own: stock, movements, transfers, missing
  units, corrections, warehouses, items. The open record is `?open=<id>`, so a
  link to a record works.
- **Warehouse work (`erp/warehouse`)** is the clerk's page, built for a phone.
  One warehouse, one job at a time: receive, pick, transfer, find. It never
  shows a cost or a price.

```
scan or type -> Enter -> what is it?
   a lot or unit the document names, a bin of this warehouse,
   a barcode, an item code, the serial or lot the last item still lacks
-> a card in the list -> one submit -> one movement
```

- **The scan field** is an ordinary text field that a keyboard-wedge scanner
  types into. Enter resolves the code and focus returns to the field. An unknown
  code changes nothing and says so. Nothing typed is cleared by a refusal.
- **Before a submit** the page says what the server would refuse and what it can
  already see: a lot past its date, a serial number scanned twice, a frozen
  warehouse, more than the document still expects.
- **Picking** holds what the order does not hold yet, then sends. If less could
  be held than was picked, it says so for each item and sends nothing.
- **A send nobody answered** keeps its body and its command id. The list is
  locked until the person sends the same command again or starts over, so one
  delivery is never booked twice.

Links other pages may use: `/erp/warehouse?job=receive&order=<purchase order>`,
`?job=receive&transfer=<transfer>`, `?job=pick&order=<sales order>`,
`?job=transfer`, `?job=find`; and `/erp/inventory?view=<view>&open=<id>`.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/(app)/erp/inventory/` | The Stock page: views, sheets and acts |
| `src/app/t/[tenantSlug]/(app)/erp/warehouse/` | The clerk's page: scan field, bench, the four jobs |
| `src/app/t/[tenantSlug]/(app)/erp/_shared/` | What the two share: list hook, sheet, pickers, dialog |
| `src/lib/erp/inventory-ui.ts`, `warehouse-work-ui.ts` | Paths, and the pure rules of the scan list |
| `src/app-layer/usecases/erp/stock-overview.ts`, `erp/inventory/stock` | The stock list, a page of items at a time |
| `src/app-layer/usecases/erp/inventory-screens.ts` | What this person may do on the two pages |
| `src/app-layer/usecases/erp/stock-items.ts`, `stock-reads.ts` | Two read filters: named items, and what one order holds |

## Decisions

- **One new read.** The API answered availability for one item only, so a list
  would have asked once per row. `GET erp/inventory/stock` answers a page of
  items with the same sums and labels; a test compares the two.
- **A warehouse another system keeps has no figure.** It is named once with that
  sentence, never as a row of zeroes. A frozen one shows the figures confirmed
  when it was frozen and when that was. No total counts either as available.
- **Actions follow the server.** The page reads what the person may do from the
  usecases' own keys. A person who prepared something is not offered its
  approval, and the server still refuses it.
- **No optimistic figures.** After an act the lists are read again. A record
  that moved meanwhile is read again and the person is asked to act again.
- **Order answers carry prices, the screen does not show them.** The purchase
  and sales order reads are the purchasing and sales pages' own. The clerk's
  page takes the lines and quantities from them. A clerk who can read the API
  can still read a price there; a separate read without one is a later step.
- **Office forms take the item's own unit.** Boxes and other units are offered
  on the clerk's page, where goods are counted as they lie.
- **Camera scanning is out of scope.** It needs a decoder, a camera permission
  and a policy change. A wedge scanner, or typing the code, does the same.
- **Not on a screen yet.** Moving goods between bins of one warehouse and
  creating an item have an API only. A warehouse picker offers the first 100
  warehouses.
