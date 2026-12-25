# 2026-12-22 — ERP sales orders, dispatch, returns and delivery outcomes (Inflect Business P25.3a)

**Commit:** see the pull request that adds this note.

## Design

A workspace that holds ERP and no CRM sends goods to its own ERP customers. The
order says what was sold and at what price; the stock journal moves the goods.

```
DRAFT -> CONFIRMED <-> PARTIALLY_DISPATCHED <-> DISPATCHED
   \        |
    `-------+-> CANCELLED     (nothing went out, nothing is reserved)
```

- **Stock acts.** Reserve, release, dispatch, customer return and undelivered
  return are movements with the source `SALES_ORDER`, posted by
  `postStockMovementInTx` alone, in its lock order: items and warehouse, the
  order's row, the replay, the brake, the checks, the movement.
- **Counters.** A line's dispatched, returned and undelivered quantities, and
  the three dispatching statuses, are written by the trigger function
  `erp_sales_order_apply_line()` from the journal's lines, for a movement and
  for the correction that reverses it. No code writes one. That is why
  `SALES_ORDER` is now a source an approved reversal may undo.
- **Outcome.** Each dispatch gets one outcome, `DELIVERED` or `UNDELIVERED`,
  with its day. A delivery moves the lines' delivered quantity
  (`erp_delivery_outcome_apply()`).
- **Attribution.** `readErpDeliveryAttribution({ month, outletId })` lists the
  deliveries of a month by delivery day in Europe/Sofia, on the days the outlet
  was in the alternative regime. Customer returns and undelivered dispatches are
  lists of their own. Nothing is filed, sent or signed.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223185000_erp_sales_orders/` | Tables, CHECKs, guard triggers, the two functions that keep counters, row policies |
| `prisma/schema/erp-sales.prisma`, `enums.prisma` | `ErpOutlet`, `ErpSalesOrder`, `ErpSalesOrderLine`, `ErpDeliveryOutcome` |
| `src/lib/erp/sales-orders.ts` | Pure rules: steps, what is left to send, soonest expiry first, regime days |
| `src/app-layer/usecases/erp/outlets.ts` | Outlets |
| `src/app-layer/usecases/erp/sales-orders.ts` | Draft, confirm, cancel, reads |
| `src/app-layer/usecases/erp/sales-order-stock.ts` | Reserve, release, dispatch, the two returns |
| `src/app-layer/usecases/erp/delivery-outcomes.ts` | Outcomes and the monthly attribution |
| `src/app-layer/usecases/erp/stock-lines.ts`, `stock-journal.ts`, `src/lib/erp/stock.ts` | Lines and refusals shared with the journal; the reversible sources |
| `src/app/api/t/[tenantSlug]/erp/{sales-orders,outlets}/` | The routes |

## Decisions

- **Drafting, confirming and cancelling take `erp_accounting.accounting_manage`,
  as a person.** It is the key P16 uses to draft and issue sales documents: an
  order fixes a price and a customer, which is not the warehouse's to decide.
  Stock acts and outcomes take `erp_inventory.warehouse`, reads
  `erp_inventory.view`, outlets `erp_inventory.manage`. The order carries
  selling prices and never a purchase cost. Since P25.3g a person who only
  moves or buys goods reads the order without its prices (`seesSalesPrices`;
  the purchasing screens note has the rule), in the month's read too.
- **An order sends only what is reserved for its own line.** The usecase and
  the trigger both refuse another order's reservation, or none. One path to a
  dispatch is what makes "reserved" mean something to two sellers at once.
- **A partial reservation is a result, not an error.** What is free is held and
  each line reports `unreservedQuantity`. Only when nothing at all is free is
  the command refused.
- **Goods come back only as the lot or serial that went out on that line**, and
  into the order's warehouse. The trigger sums the journal per lot and serial.
- **A customer returns only what was recorded as delivered.** A refused parcel
  is an undelivered return and never a customer return, so the two lists cannot
  exchange rows. A parcel accepted in part is recorded as delivered, and what
  the customer gave back is a customer return.
- **Undelivered goods may go out again.** What counts against the order is sent
  less undelivered, so a second attempt is not "more than ordered".
- **A dispatch with a recorded outcome is not reversed.** The books would
  otherwise hold a delivery of goods that never left.
- **An outlet's shop id is fixed once set**, and the order copies the outlet's
  reference and shop id, so a later month reads as it was.
- **The attribution carries quantities, unit prices and the net of whole lines
  only.** How a partly delivered line's amount is split, or a return netted, is
  an accountant's question and is not guessed.
- **An invoice is linked by reference.** P16's `NATIVE_ORDER` source already
  names an order in `sourceRef`; an order shows the invoice requests that name
  its label (`ES-0001`) to people who may read accounting. P16 is unchanged and
  writes no stock, which `tests/guards/erp-stock-single-writer.test.ts` holds.

## What was recorded after the month ended (P25.3h)

A movement or an outcome takes the day it happened, so an entry made in
January can belong to December. The month's read always counted it, silently.
It now names it as well. The owner has not chosen this yet: it is a commit of
its own.

| In `recordedLate` | What it did to the month |
| --- | --- |
| `delivered`, `undelivered` | an outcome recorded late put the order in that list |
| `customerReturns` | a return recorded late was added |
| `returnsUndone` | a return the month had when it ended was undone since |
| `dispatches` | goods sent in the month and entered late; in no list by itself, because the month counts results |

- **Late means a later day in Sofia than the month's last day**, by the moment
  the database stamped. Nothing is late while the month runs.
- **The month's figures are as before.** Late entries stay in the lists they
  belong to. `atMonthEnd` says how many each list held when the month ended.
- **The effect is given in entries and quantities, not in one amount.** How a
  part of a line is valued is still the accountant's question.
- **Nothing here says that the earlier figure was sent to anybody.** The product
  files nothing and does not know what was filed outside it.
- **A change of the shop's regime dates is not named.** `ErpOutlet` keeps
  `updatedAt` and `version`, which move on any change, a new name included, and
  it has no history. The audit row `ERP_OUTLET_UPDATED` holds the regime before
  and after, and that is where to look. Naming it on the page needs a column.
- **A dispatch undone after the month ended is not named.** It can only be one
  with no result, so no list ever held it.

## Known gaps

- P16 does not check that a `NATIVE_ORDER` reference names a real order, or that
  its amount is the order's.
- A partly dispatched order whose rest is not wanted has no closing step.
- A wrong outcome cannot be corrected.
- A draft is not edited: it is cancelled and written again.
- The attribution refuses a month with more than 5,000 rows in one list rather
  than paging or cutting it.
- No screens.
