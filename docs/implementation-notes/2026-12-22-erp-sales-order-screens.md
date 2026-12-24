# 2026-12-22 — ERP sales order and delivery screens (Inflect Business P25.3d2)

**Commit:** see the pull request that adds this note.

## Design

P25.3a gave ERP its sales orders, dispatches, returns and delivery outcomes
without a screen. This step adds the three pages and the one missing act, a
draft edited.

```
erp/sales-orders              the list (status in the URL) and the order's sheet (?order=)
erp/sales-orders/deliveries   deliveries by month: one outlet, one month (both in the URL)
erp/sales-orders/outlets      outlets: e-shop number, dates in the alternative regime
```

- **The order's sheet** shows ordered, reserved, dispatched, returned and
  undelivered per line, the movements with their outcome, and the acts the
  person may take now. It says that sending goods moves stock and an invoice
  does not.
- **The acts are the server's to offer.** `getErpSalesOrder` answers `can`
  (`salesOrderAffordances`), which asks the keys and the steps the usecases ask,
  and `desk`: the customer's name, the warehouse, how each item is counted and
  tracked, what is held place by place, and what is still out by lot and serial
  number. The dialogs choose from those lists; nobody types a lot from memory.
- **Editing a draft** (`PUT erp/sales-orders/[orderId]`) writes the whole order
  again as its next `revision`, as a purchase order's draft is edited. Lines are
  never changed or deleted. Only the current revision's lines are the order's,
  and the three trigger functions read only those.
- **Two returns, two dialogs.** A customer return offers what was recorded as
  delivered; an undelivered return offers what went out and was never delivered.
  Each says what the other is for.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223192000_erp_sales_order_edits/` | `revision` on orders and lines; the guard admits an edit; the line functions read the current revision |
| `src/app-layer/usecases/erp/sales-orders.ts` | `updateErpSalesOrder`; `desk` and `can` on the order's read; labels on the list |
| `src/app-layer/usecases/erp/sales-order-desk.ts` | What the screens need beside the order; the affordances |
| `src/lib/erp/sales-orders.ts` | The EDIT step; what each return may still take |
| `src/lib/erp/send-ui.ts` | A method parameter, for `PUT` and `PATCH` |
| `src/app/t/[tenantSlug]/(app)/erp/sales-orders/` | The pages, the sheet and the dialogs |
| `src/lib/modules/erp/manifest.ts` and the navigation registries | The rail entry and the three pages |

## Decisions

- **No closing step for a partly dispatched order.** `ErpSalesOrderStatus` has
  no value for "sent in part, the rest not wanted". `DISPATCHED` would say
  something false and is computed by the trigger, and `CANCELLED` means nothing
  went out. A confirmed order with nothing sent and nothing reserved is already
  cancelled with a reason code. Closing the rest needs an enum value, which lands
  in two deploys, and is left for its own step.
- **An edit takes the version it read and no command id.** Sending it twice
  meets the version check, so nothing is written twice.
- **The read names the customer.** Goods are sent to somebody, so the legal name
  is shown under `erp_inventory.view`. No other detail of the customer is, and
  no cost.
- **Held stock is released before an order is cancelled.** Whoever writes orders
  may not hold the warehouse's key, so the sheet says so rather than offering a
  button the server refuses.
- **Quantities in the stock dialogs are in the item's base unit**, because that
  is what is held and sent. The line keeps the unit it was sold in.
- **Totals are the server's.** The form shows no estimate; the order shows what
  was stored.
- **A stale refusal closes the dialog and asks the person to act again.** Any
  other refusal re-reads the order under the open dialog and keeps what was
  typed.
- **The order opens as a sheet, not a page**, so the list and its filter stay.

## Late entries on the month's page (P25.3h)

When something was recorded after the month ended, a notice above the lists
says how many entries, and a section below them names each one with its day and
the day it was recorded. For each list that changed it says what the list held
when the month ended and what it holds now. Without late entries neither is
shown.

## Known gaps

- The closing step above.
- A wrong outcome cannot be corrected (P25.3a).
- An order's read names at most 1,000 held places and 1,000 lots still out, and
  says when there are more.
