# 2026-12-22 — A supplier bill is matched when its supplier has an open order (Inflect Business P25.3f)

**Commit:** see the pull request that adds this note.

## Design

Owner decision, 2026-12-22: a bill from a supplier with an open order for the
goods is matched first; any other bill, such as rent, posts as it did.

```
postErpSupplierBill
  ├─ match held (BLOCKED, DISPUTED) ─────────────▶ 409 ERP_BILL_MATCH_HOLDS   (P25.3b)
  ├─ match settled ──────────────────────────────▶ posts
  ├─ statement that stands ──────────────────────▶ posts
  ├─ supplier has an open order in the currency ─▶ 409 ERP_BILL_NEEDS_MATCH, naming the orders
  └─ otherwise ──────────────────────────────────▶ posts
```

An order is **open** when it is approved, for this supplier, in the bill's
currency, and either goods are still expected on it, or goods were received
and kept that no settled match has billed.

| Order | Open? |
| --- | --- |
| draft, submitted, cancelled | no |
| approved, partly received | yes, whatever was billed |
| received or closed, with goods not billed | yes |
| received or closed, everything billed | no |

The rule is pure in `lib/erp/bill-order-need.ts`; its one read is the database
function `erp_open_purchase_orders`, which the usecase, the list on the screen
and the two triggers all call.

A person who may post the bill can say it is not for goods on an order, once
per bill, with a closed reason. `SERVICE` and `RENT_OR_UTILITIES` stand at
once. `GOODS_NOT_ORDERED` and `OTHER` (with an encrypted note) wait for a
second person holding the key that accepts a mismatch.

Locks are taken in one order: the bill's book, then the supplier's orders. An
order takes the supplier's lock by trigger as its last lock when it opens.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223194000_erp_bill_needs_match/` | The open-order function, the statement table and its guard, the supplier lock, the two posting triggers |
| `src/lib/erp/bill-order-need.ts` | What an open order is, and what a bill waits for, pure |
| `src/app-layer/usecases/erp/bill-order-needs.ts` | The one read, and the posting's question |
| `src/app-layer/usecases/erp/bill-order-statements.ts` | Saying a bill is not for an order, and confirming it |
| `src/app-layer/usecases/erp/purchasing-screens.ts` | `listErpBillsWaitingForOrder`, with what each reader may do |
| `src/app/t/[tenantSlug]/(app)/erp/purchasing/bill-matches/` | The waiting list above the matches, and its two dialogs |

## Decisions

- **The gate is the posting, not the bill's approval.** A held match refuses
  there, a match needs an approved bill to compare, and goods may arrive
  between the two.
- **The database refuses the same posting for any writer**, on the journal's
  source event and on the bill's stamp, as for a held match. A bill already in
  the ledger is not asked again, so an order approved between its journal and
  its stamp cannot strand it.
- **An order opens before a posting asks, or after it.** Approval, goods sent
  back, and a corrected return on a finished order take the supplier's lock. A
  posting judged first stands, whatever is approved next.
- **A match or a dispute in another book is judged when the posting asks.** The
  book's lock orders everything about one bill. A match of another book's bill
  can settle or free the same order's goods beside it; the posting sees what
  was committed when it asked.
- **A closed order with goods not billed is open.** Its bill is still to come,
  and it is the bill the comparison exists for.
- **A received order whose bill was posted without a match stays open.** Bills
  posted before this step settled nothing, so the supplier's next bill is
  compared, or somebody says what it is for. The same holds for an order billed
  for slightly less than was kept. Nothing closes an order by guessing.
- **Another currency's order is not a candidate**, because a match between
  currencies is refused: the bill would have no way out but a statement.
- **One company under two supplier records cannot be detected.** An order under
  the other record is not found and the bill posts.
- **A statement does not outrank a match.** A compared bill takes none, and a
  bill compared after a statement is decided by its match.
- **Credit notes and corrections are untouched.** ERP keeps no supplier credit
  note, and a correction is a reversal or manual journal, which is not a
  bill's posting.
- **The second person gets no task.** The bill is on the waiting list, with
  Confirm for whoever may do it.
- **The list is on the matches page and reads at most 200 bills**, oldest due
  first, and says when there are more. An accountant without the stockroom's
  view key does not reach that page; the routes under `supplier-bills` take the
  accounting keys.
