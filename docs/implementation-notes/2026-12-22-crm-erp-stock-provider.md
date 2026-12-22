# 2026-12-22 — CRM reads ERP's stock, read-only (Inflect Business P25.3c)

**Commit:** see the pull request that adds this note.

## Design

```
CRM usecase ─▶ stockAdapterFor(ctx, connection)      src/lib/crm/stock/resolve.ts
                 └ ERP_INVENTORY ─▶ inventory-provider.ts   (CRM's words)
                       └ Platform registry            src/lib/modules/stock-read.ts
                           · both modules held in full, asked on every read
                           · READ ONLY transaction, holding ERP and nothing else
                             └ ERP_STOCK_READER       src/lib/modules/erp/stock-read.ts
                                 └ usecases/erp/stock-provider-read.ts
```

CRM's stock adapter has four reads, and the new provider has the same four. A
sales order fulfilled from ERP's stock moves ERP's journal once, when the
warehouse posts the dispatch. CRM then reads the journal and repeats what it
says onto its own order. CRM has no way to move, reserve or value anything.

**Availability.** Per warehouse, from ERP's balances: storage bins, not
expired, less what ERP reserved. The source time is the time of the read.

| Warehouse | What CRM is told | What CRM shows |
|---|---|---|
| kept by ERP | the balance, as of now | FRESH |
| frozen | the balance, as of its freeze, `notPromised` | STALE, and never "enough" |
| kept by another system | no figure, and the answer is `incomplete` | STALE when another warehouse has a figure, else UNAVAILABLE |

An item ERP does not know is UNAVAILABLE, not zero.

**Movements.** `DISPATCH` is a DELIVERY; `CUSTOMER_RETURN` and
`UNDELIVERED_RETURN` are a RETURN. The source id is `erp-mv:<movement number>`
and the cursor is the last number read. The journal's numbers have no gaps and
commit in order, so a cursor passes over nothing. The order is found by the
customer's reference on ERP's sales order when it is written as CRM writes its
own, `SO-0001`.

## Files

| File | Role |
|---|---|
| `prisma/migrations/20261223190900_crm_stock_provider_erp_value/` | The enum value, alone, so it can be deployed before its readers' writer |
| `prisma/migrations/20261223191000_crm_erp_stock_provider/` | The item link's and movement line's CHECKs take ERP's unit, warehouse and lot codes (one line of text, not the synthetic provider's alphabet) |
| `src/lib/modules/stock-read.ts`, `stock-read-types.ts` | The Platform registry and the contract's types |
| `src/lib/modules/erp/stock-read.ts`, `usecases/erp/stock-provider-read.ts` | ERP's declared reader, `inflect-erp-stock-read/1`, and its queries |
| `src/lib/crm/stock/inventory-provider.ts`, `inventory-provider-brake.ts` | ERP's answers in CRM's terms, and the brake |
| `src/lib/crm/stock/{contract,availability,movements,resolve}.ts` | `NOT_OFFERED`, `incomplete` and `notPromised`; the offered providers |
| `usecases/crm/stock-{connections,links,availability,mirror}.ts` | The context handed to the adapter; a provider not offered is refused |
| `admin/crm/stock/*` | The provider choice lists only what is offered, and a connection that lost its provider says so |
| `eslint-rules/module-boundaries.js` | The seam from the registry to a module's `stock-read.ts` |

## Decisions

- **A movement undone in ERP is told as a second, opposite movement.** The
  other choice was to leave both out. It fails when CRM has already read the
  first: its source id is counted, nothing takes it back, and CRM shows a
  delivery that did not happen. With both told, the net is the same whether CRM
  reads between the two or after both. Known limit: when CRM refused the first
  (say, the order was not confirmed yet), it may refuse the second as returning
  more than was delivered. Both refusals leave the count at nothing, which is
  right.
- **After an undone dispatch the order reads "partly fulfilled" with a net of
  nothing**, as it does after a full return. That is P10.2's status rule, and it
  is unchanged.
- **The delivery reference carries the movement's number** (`WB-17 #42`). CRM
  counts a delivery reference once per order, and one waybill can be sent,
  undone and sent again.
- **Both modules are asked for on every read, not when the connection is made.**
  A workspace that loses either gets `NOT_OFFERED`, the same failure as while
  the brake holds the provider back. A lapsed term (read only) counts as not
  held: an acting reader needs the module in full.
- **The registry asks what the workspace holds, not the person.** A seller has
  no ERP key and reads no ERP row. CRM's own gate decides who sees
  availability, and the registry's transaction is the only place the ERP rows
  are opened.
- **Another system's warehouse makes the whole answer incomplete.** ERP cannot
  know what is in it. Leaving it out silently would read as "that is all there
  is". A warehouse nobody uses can be archived.
- **The enum value has its own migration.** A container whose Prisma client
  predates the value fails every read of a row carrying it, and the brake keeps
  any row from carrying it until every container knows it.
- **ERP's own reservation for the same order lowers the figure CRM shows for
  it.** Once ERP reserves the goods for `SO-0001`, CRM's line for `SO-0001`
  sees them as taken. The figure is what may still be promised to anybody.
- **A customer's own reference written like `SO-0001` would match CRM's order
  of that number.** The movement still has to be of an item linked to a product
  on that order and within what was ordered, so a wrong match is refused or
  bounded, not hidden.
