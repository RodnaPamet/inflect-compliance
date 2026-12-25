# 2026-12-22 — ERP sales orders: who confirms, and closing what is not wanted (Inflect Business P25.3e)

**Commit:** see the pull request that adds this note.

## Design

Owner decision, 2026-12-22: "Editors enter and confirm unless admins enable
second approver".

```
DRAFT -> CONFIRMED <-> PARTIALLY_DISPATCHED <-> DISPATCHED
   \        |  \            |
    `-------+-> CANCELLED   |     nothing went out, nothing is reserved
               `------------+-> CLOSED     the rest is not wanted, nothing is reserved
```

- **A key of its own.** Writing, editing, confirming, cancelling and closing a
  sales order takes `erp_inventory.sales`: OWNER, ADMIN and EDITOR, a person.
  It was `erp_accounting.accounting_manage`, which an editor does not hold.
- **The rule.** `ErpPurchasingPolicy.salesOrderSecondPerson`, off by default.
  Off, the author may confirm. On, whoever confirms also holds
  `erp_inventory.approve` and wrote neither the order nor its current revision
  (`revisedByUserId`). The confirmation keeps the rule it was made under
  (`confirmRule`).
- **When it is read.** A confirmation takes the advisory lock
  `erp-sales-confirm-rule:<workspace>` shared, then reads the rule. A trigger
  on the policy takes the same lock alone when the rule changes. So each
  confirmation is wholly before a change or wholly after it.
- **Closing.** A confirmed or partly dispatched order, a listed reason, words
  for "another cause", the version read, and a command id. What was not sent
  becomes `notSentQuantity` and nothing is outstanding. Reserving and
  dispatching are refused from then on. Goods may still come back, an outcome
  may still be recorded, and a dispatch written in error may still be undone.
- **Who may, in words.** The order's read answers `can.confirmRule` and
  `can.confirmRefusal`, computed by the function the usecase refuses with
  (`salesConfirmRefusal`), and the sheet says it in a sentence.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223193000_erp_sales_order_closed_value/` | The status value, alone |
| `prisma/migrations/20261223193100_erp_sales_order_confirm_close/` | Columns, two CHECKs, the rule's lock, the order guard and the journal's line function again |
| `src/lib/erp/sales-orders.ts` | Pure rules: who confirms, what closing leaves |
| `src/app-layer/usecases/erp/sales-orders.ts`, `sales-order-desk.ts`, `sales-order-stock.ts`, `supplier-terms.ts`, `policy.ts` | The acts, the offers, the setting, the key |
| `src/lib/permissions.ts`, `src/lib/modules/erp/manifest.ts` | `erp_inventory.sales` |
| `src/app/api/t/[tenantSlug]/erp/sales-orders/[orderId]/close/route.ts` | The new route |
| `.../erp/sales-orders/{CloseOrderModal,ConfirmRuleModal}.tsx` | Closing, and the setting |
| `.../erp/_shared/ActModal.tsx` | The one act dialog, now also of the sales order screens |

## Decisions

- **Confirming under the rule takes both keys.** `approve` alone does not
  write sales orders, so it does not confirm them either. OWNER and ADMIN hold
  both.
- **A lock of its own, not a lock on the policy row.** A change of the policy
  locks its row before the trigger runs, so a confirmation that also locked the
  row could wait in the other order.
- **An administrator may switch the rule off and then confirm.** The owner
  asked for a rule that administrators switch. The change takes a person, never
  an API key, and is audited with both values.
- **The setting is changed on the sales orders page.** It is stored with the
  purchasing tolerances, but the page that shows them is about supplier bills.
  A save there names no rule and leaves it as it is.
- **The status value has its own migration.** PostgreSQL does not use a new
  enum value in the transaction that adds it.
- **The note is `orderClosingNote`, encrypted.** The guard admits the key
  rotation's re-wrap of it and nothing else. After a workspace's purge the
  retained order keeps its reason code readable and its note not.
- **An order wholly sent is not closed.** Nothing of it is unwanted. When its
  goods come back as undelivered it returns to an open status, and may be
  closed then.
- **One act dialog, one list hook, one "Show more".** The sales order screens
  use those of `erp/_shared`, so their confirm buttons end in `-confirm`. The
  two item pickers stay two: the sales one waits before it searches and says
  when a search failed.

## Known gaps

- A closed order is not opened again: it is written as a new one.
- `erp/purchasing/_shared` keeps its own copies of the list hook, the "Show
  more" row and the item picker.
