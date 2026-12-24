# 2026-12-22 — ERP purchase orders and their approval (Inflect Business P25.1b)

**Commit:** see the pull request that adds this note.

## Design

A purchase order is what the workspace asks one supplier to deliver to one
warehouse. It is the authority a receipt (P25.2) and the supplier's bill are
matched against.

```
DRAFT -> SUBMITTED -> APPROVED -> PARTIALLY_RECEIVED -> RECEIVED
  ^  \        |  \        |  \            |
  |   \       |   \       |   `-> CLOSED <'   (the rest will not come)
  |    `------+----`------'-> CANCELLED       (nothing was received)
  `-- return -'
```

- **Pricing.** `planPurchaseLine` turns one asked line into a stored one: the
  ordered quantity as typed, the quantity in the item's own unit through the
  conversion in use, the unit price (typed, or the supplier's term when it is
  in the same unit and currency), the net amount and the VAT rate. A quantity
  that does not convert exactly is refused, never rounded.
- **Approval.** Submitting names an approver and opens one task in the shared
  task engine, linked to the order. The decision names the order's version and
  the content hash that was read. Whoever approves holds
  `erp_inventory.approve` in person and neither wrote nor submitted the order.
- **Receiving.** A line's received and returned quantities, and the receiving
  statuses, are written only by the trigger function
  `erp_purchase_order_apply_line()`, from the stock journal's lines. The guard
  triggers refuse any other writer.

`planPurchaseReceipt` decides a delivery before anything is posted. The usecase
that posts one is added with the stock writer.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223181000_erp_purchase_orders/` | Tables, CHECKs, the two guard triggers, the stock journal's function, row policies |
| `prisma/schema/erp-purchasing.prisma`, `enums.prisma` | `ErpPurchaseOrder`, `ErpPurchaseOrderLine`, `ErpPurchaseOrderStatus` |
| `src/lib/erp/purchasing.ts` | Pure rules: line pricing, totals, step graph, content hash, receipt plan |
| `src/app-layer/usecases/erp/purchase-orders.ts` | The commands and reads |
| `src/app-layer/schemas/erp/purchase-order.schemas.ts` | Strict request bodies |
| `src/app/api/t/[tenantSlug]/erp/purchasing/orders/` | The routes |

## Decisions

- **An edit writes a new set of lines under the next `revision`.** `app_user`
  may not delete a statutory record, so lines cannot be replaced in place. A
  reader filters lines by the order's current revision.
- **The order number is an integer**, printed `PO-0001`, taken under an
  advisory lock per workspace. A repeated command waits on the same lock and
  answers with the first order.
- **Any eligible approver may approve, not only the one named.** The task says
  who was asked; a sick approver should not stop a delivery. The author and the
  submitter are refused by the usecase, with an `AUTHZ_DENIED` row, and by a
  CHECK.
- **A return needs the approval key but no second person.** It gives nothing
  away.
- **The order's own state decides, not its task.** A task finished by hand is
  left as it is, and the order still waits for its approval.
- **The status follows what was kept** (received less returned). Goods sent
  back reopen the shortage, so an order never reads as received while less than
  was ordered is in the warehouse.
- **The tolerance is checked twice**: by the plan, which says the most a line
  still takes, and by the trigger function, which holds under two deliveries at
  once because it locks the order first.
- **Supplier, warehouse, item and people are plain ids.** The order outlives a
  tenant purge and those records do not. The guard trigger checks that the
  supplier and the warehouse are the workspace's own.
- **VAT is rounded on each line**, as on a sale, so an order's total is the sum
  of what is printed on it.
- **The trigger on `ErpStockMovementLine` is attached only where that table
  exists.** It is created by a later migration, which must attach it:

  ```sql
  CREATE TRIGGER erp_purchase_order_apply_line AFTER INSERT ON "ErpStockMovementLine"
      FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_apply_line();
  ```
