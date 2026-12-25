# 2026-12-22 — ERP stock movement journal (Inflect Business P25.2a)

**Commit:** see the pull request that adds this note.

## Design

Stock is an append-only journal of movements and signed lines. Everything else
is derived from it, by the line trigger, in the transaction that writes the
line:

```
postStockMovementInTx ──▶ ErpStockMovement + ErpStockMovementLine
                                   │ erp_stock_line_guard (may this line be?)
                                   ▼ erp_stock_line_apply
          ErpStockBalance · ErpStockReservation · ErpStockSerial.receivedLineId · ErpCostEvent
```

`app_user` may insert a movement that keeps every rule, because that is how
the application writes one. It can change or delete none, and a direct write of
a balance, a reservation, a serial's receipt or a cost event is refused
(`ERP_STOCK_DERIVED`).

One function writes the journal, `postStockMovementInTx`. Direct receipts,
reservations, releases, dispatches and relocations use it now. A receipt
against a purchase order (P25.1b), a transfer (P25.2b) and a sales order's
dispatch (P25.3a) call it with their own `sourceKind`, `sourceId` and
`sourceLineId`; the steps are written at the top of `stock-journal.ts`.

A warehouse is written by one system at a time. An ERP window opens only from
an `ErpStockActivation`: one person prepares the opening count and the cutover,
another approves it, naming every line the other system still holds stock on.
Approval closes the other system's window, opens ERP's, and posts the opening
and the held quantities as reservations, together. Handing back closes ERP's
window, and is refused while stock is reserved or on its way.

A correction is the same two-person act, and the only movement a frozen
warehouse takes. Undoing a movement is a correction whose lines are the exact
inverse of its lines, once.

Locks are taken in one order: one advisory key per item (sorted), the
warehouse rows, the source document's row, then the movement number.

## Files

| File | Role |
|---|---|
| `prisma/schema/erp-stock.prisma`, `prisma/migrations/20261223182000_erp_stock_journal/` | Nine tables, their row policies, CHECKs and triggers; completes the authority, tracking and bin triggers of P25.1a |
| `src/lib/erp/stock.ts`, `src/lib/erp/stock-brake.ts` | Pure rules (signs, sources, first expired first out, availability); the brake |
| `src/app-layer/usecases/erp/stock-journal.ts` | Locks, replay, the one writer |
| `src/app-layer/usecases/erp/stock-lines.ts` | What was asked, turned into lines: units, lots, serials, allocation |
| `src/app-layer/usecases/erp/stock-movements.ts` | Direct receipt, reserve, release, dispatch, relocate |
| `src/app-layer/usecases/erp/stock-{decisions,activations,corrections}.ts` | Prepared by one, decided by another; hand back; undo |
| `src/app-layer/usecases/erp/stock-reads.ts` | Balances, availability, reservations, movements, the warehouse journal, `reconcileWarehouse` |
| `src/app/api/t/[tenantSlug]/erp/inventory/` | Nineteen route files over them |

## Decisions

- **The database holds the rules, and the usecases say them first.** A usecase
  refuses with a reason a person can act on. The triggers hold the same rule
  for any other writer, so a later step cannot forget one.
- **One advisory key per item, not per warehouse and item.** A transfer touches
  an item in two warehouses, and a serial is one unit wherever it is. One key
  makes both take turns, at the cost of two warehouses moving the same item one
  after the other.
- **The retained rows keep codes beside ids.** Movements, lines, cost events,
  activations and corrections are kept with the books after a tenant purge.
  Items, bins, lots, serials and balances are not, and have no key from the
  retained rows, so the purge removes them and a line still says what moved.
- **Expiry is judged on the day the movement happened, in Europe/Sofia.** A lot
  is good through its last day. A receipt may put an expired lot down; nothing
  takes it out but a correction.
- **A relocation leaves no cost event**, because nothing changed hands or place
  of valuation. Every other on-hand line leaves one, unpriced until P26.
- **Stock left from an earlier ERP window is written out at the next opening**,
  by its own movement, so the journal still sums to the balances.
- **What an earlier window moved cannot be undone in a later one.** The later
  opening counted what those movements left.
- **Only DIRECT and CORRECTION movements can be undone for now**
  (`ERP_STOCK_REVERSIBLE_SOURCES`). A purchase or sales order counts what was
  received or dispatched; its step adds its source once that count follows.
- **`supportRef`, not `evidenceRef`, names the paper behind a correction.** The
  second is a field name of the encryption manifest, which would encrypt it on
  a model outside the manifest.
- **The brake stops postings only** (`ERP_STOCK_WRITES_ACTIVE`). Replays, reads,
  preparing, rejecting and handing back go on. One warehouse is stopped by
  freezing it.
