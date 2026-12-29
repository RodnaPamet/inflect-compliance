# 2026-12-22 — ERP transfers, missing units, freeze and recovery (Inflect Business P25.2b)

**Commit:** see the pull request that adds this note.

## Design

A transfer is two halves that nothing ties together in time:

```
dispatch  ──▶ TRANSFER_OUT at the source ──▶ in transit (in no balance, on the transfer's lines)
receipt   ──▶ TRANSFER_IN at the destination, once or several times
exception ──▶ units reported missing: still in transit, not receivable, one task
   FOUND               TRANSFER_IN at the destination
   RETURNED_TO_SOURCE  TRANSFER_IN at the source
   WRITTEN_OFF         TRANSFER_IN at the destination, then an approved CORRECTION out of the same bin
```

A receipt that is interrupted leaves the units in transit, where the transfer,
the availability read and the conservation read show them. For an item, what
lies in every warehouse plus what is in transit is what the journal let in and
out: a transfer moves units between the two and creates none.

The journal of P25.2a stays the one writer of stock. `erp_stock_transfer_move`
runs on every TRANSFER line it writes, and moves `received`, the transfer's
status and its version. It refuses more than is on its way, a receipt before
the dispatch, another warehouse, and another item, lot or serial than was sent.

A frozen warehouse takes no movement but an approved correction, and its
figures carry the time they were last confirmed. Somebody other than the
person who froze it lifts it, once its balances are the sum of its journal.

Locks: items and warehouses, the transfer's row, the exception numbers (or the
correction numbers), then the movement number.

## Files

| File | Role |
|---|---|
| `prisma/schema/erp-stock.prisma`, `prisma/migrations/20261223183000_erp_stock_transfers/` | Three tables, their row policies, CHECKs and triggers; the freeze trigger; the hand-back trigger replaced |
| `src/lib/erp/stock-transfers.ts` | Pure rules: what a line breaks down into, labels, the conservation verdict, the closed codes |
| `src/app-layer/usecases/erp/stock-transfers.ts` | Dispatch, receive, list, detail |
| `src/app-layer/usecases/erp/stock-transfer-records.ts` | How a transfer and an exception are read and shown |
| `src/app-layer/usecases/erp/stock-exceptions.ts` | Report missing units, resolve them, list, detail |
| `src/app-layer/usecases/erp/warehouse-freeze.ts` | Freeze and unfreeze |
| `src/app-layer/usecases/erp/stock-recovery.ts` | One warehouse's recovery read; conservation per item for the company |
| `src/app/api/t/[tenantSlug]/erp/inventory/` | Ten route files over them |

## Decisions

- **Reporting a missing unit moves nothing.** It holds the unit back from every
  receipt, so the same unit cannot both arrive and be missing. It stays open
  while stock writes are paused, because it posts nothing.
- **A write-off is an arrival and a correction, not a line that vanishes.** The
  correction is the two-person record of P25.2a: whoever reported the units is
  its preparer, and whoever resolves the exception approves it. Every unit that
  was sent stays in the journal.
- **A frozen destination does not stop a dispatch.** Each half asks about its
  own warehouse. The receipt is what a freeze stops, and the units wait in
  transit.
- **The hand-back reads transfers, not journal sums.** A unit returned to its
  source or written off is settled at a warehouse other than the one it was
  sent to, so a sum per warehouse cannot say whether anything is on its way.
  Neither end is handed back while a transfer is open.
- **`outcome`, not `resolution`, is the column.** The second is a field name of
  the encryption manifest, which would encrypt it on a model outside the
  manifest and fail its CHECK.
- **A warehouse nothing has moved in is `EMPTY`, not reconciled.** It may still
  be let go, and the answer says which of the two it was.
- **Conservation counts a warehouse handed back.** ERP's last figure for it is
  part of what the journal let in, shown apart as `handedBack`: it is not
  today's stock there.
- **`received` is never changed back.** A transfer movement is not reversible.
  A receipt entered wrongly is put right by a correction or a transfer the
  other way.
