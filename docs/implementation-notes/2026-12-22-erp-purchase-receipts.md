# 2026-12-22 — ERP purchase receipts and supplier returns (Inflect Business P25.2a2)

**Commit:** see the pull request that adds this note.

## Design

A delivery against a purchase order, and goods sent back to the supplier, are
stock movements whose source is the order. The one stock writer posts them, and
a trigger on the journal's lines moves the order with them:

```
receiveErpPurchaseOrder            ──▶ postStockMovementInTx (RECEIPT)
returnErpPurchaseOrderToSupplier   ──▶ postStockMovementInTx (SUPPLIER_RETURN)
decideStockCorrection (an undoing) ──▶ postStockMovementInTx (CORRECTION)
                                          │ erp_purchase_order_open_guard   the order takes deliveries
                                          ▼ erp_purchase_order_apply_line   after each line
                       ErpPurchaseOrderLine.receivedQuantity / returnedQuantity
                       ErpPurchaseOrder.status / version
```

P25.1b wrote the trigger function before the journal's tables existed. This
step completes it against them and attaches it.

- **Receiving.** A request names order lines, bins and quantities. The
  warehouse is the order's. A line may arrive in parts, over several lots, by
  serial number, and in any unit with a conversion in use.
  `planPurchaseReceipt` refuses a delivery over what was ordered plus the
  workspace's tolerance, and says the most the line still takes.
- **Sending back.** Goods leave from the bin, lot or serial number that is
  named, quarantined and expired stock included. `planSupplierReturn` refuses
  more than the order brought in and still keeps, and a lot or a serial number
  goes back only on the line it came in on.
- **A mistaken delivery** is undone by the two-person reversal of P25.2a, which
  now takes a purchase order's movements too.
- **The order's read** lists its movements, newest first, with what each did to
  which line and the movement that undid it.

Locks are taken in one order everywhere: the items and the warehouse, the
order's row, then the movement number.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223182500_erp_purchase_receipts/` | The line function, completed and attached; the guard on the movement |
| `src/app-layer/usecases/erp/purchase-receipts.ts` | Receiving and sending back |
| `src/app-layer/usecases/erp/purchase-orders.ts` | The order's read with its movements; the order's row lock |
| `src/app-layer/usecases/erp/stock-corrections.ts` | Holds the order's row before undoing its movement |
| `src/app-layer/usecases/erp/stock-lines.ts` | `namedPartsInTx`: free stock exactly where a request says it is, shared with relocations |
| `src/lib/erp/purchasing.ts` | `planSupplierReturn` |

## Decisions

- **Whether an order is open is asked at the movement, not at its lines.** The
  first lot of a delivery may complete the order, and the second, inside the
  tolerance, is still the same delivery.
- **The tolerance holds on every line that adds stock**, undoing a return
  included. Goods went back, the replacement arrived, and undoing the return
  would keep more than was ordered; it is refused.
- **An undoing finds its order line through the line it undoes**, never through
  what the correction says about itself.
- **A delivery of which part went back cannot be undone** until the return is.
- **A closed order still sends goods back and is still corrected**, and stays
  closed. Closing says the rest will not come, not that what came is right.
- **An untracked item's return is checked by quantity alone.** Loose goods of
  two orders in one bin cannot be told apart; what each order brought in can.
- **A repeated command is answered before the order's status is asked**, so
  the delivery that completed an order can be repeated safely.
- **The stock movement and the order each get an audit row.** The movement's
  says what moved; the order's says which status it left and reached.
- **A supplier's bill does not hold a delivery in place.** Undoing one after it
  was billed is a difference the bill's match shows (P25.3b), not a reason to
  leave stock wrong.
