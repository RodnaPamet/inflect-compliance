# 2026-12-18 — CRM stock mirror: availability, deliveries and returns (Inflect Business P10.2)

**Commit:** see the pull request for P10.2.

## Design

```
stock manager ─► admin/crm/stock-connections        one connection in use per workspace
                   POST / PATCH (rename, stop, resume)    no credential, SYNTHETIC only
                   …/links  PUT  (product ↔ provider item, checked against the provider)
                   …/items  GET  (the provider's items, with the product each is linked to)

seller        ─► crm/orders/<id>/availability  GET     one batched provider read per order
                   FRESH / STALE / UNAVAILABLE / NOT_LINKED / UNIT_MISMATCH per line

seller        ─► crm/stock-refresh  POST                 inline, ≤ 10 pages × 50
                   provider page (outside any tx)
                     └─ per movement, one tx:
                          refresh lock → revision lock → order FOR UPDATE → order stock lock
                          planStockMovement → APPLIED | REJECTED(reason) | REPLAYED | SOURCE_CHANGED
                          order status (CONFIRMED ↔ PARTIALLY_FULFILLED ↔ FULFILLED) + FULFILMENT event
                          timeline ORDER_DELIVERED / ORDER_RETURNED, audit row
                   cursor: conditional update after the whole page
```

The stock system is the authority on what physically left and came back.
CRM keeps a copy of each movement under the provider's source id and counts
it on the order its reference names; it never writes to the stock system
and never values stock. ERP's own inventory (P25) will be a second,
read-only provider behind the same seam (`stockAdapterFor`).

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-orders.prisma`, `enums.prisma`, `crm.prisma`, `auth.prisma` | Connections, item links, movements and their lines, the fixture tables; the provider, link-state, movement-kind and movement-state enums; two timeline kinds and the FULFILMENT event kind |
| `prisma/migrations/20261219120000_crm_stock_kinds/` | The new enum values, in a migration of their own so the next one may name them |
| `prisma/migrations/20261219120100_crm_stock_fulfilment/` | Tables, partial uniques, CHECKs, the connection, link, movement and line triggers, RLS and grants |
| `src/lib/crm/stock/contract.ts` | The adapter contract every provider answers in |
| `src/lib/crm/stock/synthetic.ts` | The synthetic provider over CRM's fixture tables |
| `src/lib/crm/stock/resolve.ts` | `stockAdapterFor`, the one seam a provider is added at |
| `src/lib/crm/stock/quantity.ts` | Decimal-text quantities as BigInt millionths, never floats |
| `src/lib/crm/stock/movements.ts` | Reading a raw movement and `planStockMovement`, pure |
| `src/lib/crm/stock/availability.ts` | One line's availability from a provider answer, pure |
| `usecases/crm/stock-connections.ts` | Create, rename, stop and resume a connection |
| `usecases/crm/stock-links.ts` | Link a product to an item; list links and provider items |
| `usecases/crm/stock-availability.ts` | An order's availability, read live |
| `usecases/crm/stock-mirror.ts` | `refreshCrmStockMovements` |
| `usecases/crm/stock-fulfilment.ts` | Delivered, returned and net per order line, on the order read |
| `src/lib/crm/order-brake.ts` | `CRM_STOCK_REFRESH_ACTIVE` |

## Decisions

- **Read, never write.** The plan keeps P10 free of stock writes and
  valuation; the adapter contract has no write verb at all, so a provider
  added later cannot be asked to reserve or move anything from CRM.
- **One connection in use.** Two stock sources for one workspace would let
  the same unit appear available twice (the P10.H regression). Switching
  provider is stopping one connection and starting another; what the first
  mirrored stays under its own source ids.
- **Refuse, never trim.** A movement that would over-deliver, over-return,
  mix units or name a line the order lacks is kept REJECTED with a reason
  rather than applied in part: a partial application would make CRM's
  totals disagree with the stock system's silently.
- **Source id plus content hash.** Replaying the same movement writes
  nothing; a movement read again with different content keeps the first
  reading and is audited, because CRM cannot tell which reading the
  provider meant.
- **A movement without a usable source id stops the read.** Skipping it
  would lose a delivery for good; the cursor stays until the provider
  answers in shape.
- **One batched availability call per order.** A provider that does not
  answer the batch makes every linked line UNAVAILABLE; no line is shown
  with a figure from a different read.
- **STALE keeps its figures but never says there is enough.** A seller can
  see the last answer and its time, and no stale figure promises stock.
- **The refresh is inline and person-started.** A periodic per-workspace
  read waits for the scheduler P08 deferred; a tenant-less `crm-` job would
  pause `NO_TENANT`.

## Not done here

- The screens (order fulfilment panel, the stock connection admin page) are
  the next step.
- ERP's native stock mode is blocked until P25 builds stock; until then the
  external (synthetic) provider is the only one.
