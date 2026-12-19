# 2026-12-18 — CRM stock screens: deliveries panel and stock connections (Inflect Business P10.2b)

**Commit:** see the pull request for P10.2b.

## Design

```
order sheet ─► FulfilmentPanel
                 figures per line (ordered · delivered · returned · net)   from the order read
                 movements read, counted or refused with the reason
                 Check stock        (can.checkStock)   GET crm/orders/<id>/availability, only when asked
                 Read deliveries now (can.refreshStock) POST crm/stock-refresh, then the order is read again

admin/crm/stock ─► StockConnectionsClient            GET admin/crm/stock-connections
                     └─ StockConnectionSheet          GET …/<id>, GET …/<id>/items?search=&cursor=
                          Link a product ─► LinkProductModal
                                              GET …/<id>/links?productId=<p>&limit=1   (the product's current link)
                                              POST …/<id>/links {productId, externalItemId, expectedLinkId, commandId}
                          Unlink        ─► UnlinkProductDialog ─► POST …/links {externalItemId: null, expectedLinkId}
                          Rename / Stop using / Use again ─► PATCH …/<id> {expectedVersion, …}
```

The screens read and change only CRM's own records: which item a product
is, and which connection is in use. Delivering, returning and reserving
stay in the stock system.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/(app)/crm/orders/FulfilmentPanel.tsx` | The order's deliveries, returns, availability check and read |
| `src/app/t/[tenantSlug]/(app)/crm/orders/order-ui.ts` | Availability state and detail keys, movement kind and read outcome keys |
| `src/app/t/[tenantSlug]/(app)/admin/crm/stock/*` | The admin page, the connection sheet, the add, link and unlink dialogs, pure helpers |
| `src/lib/crm/stock/screens.ts` | Paths, badge variants, command ids and the link body both surfaces use |
| `src/app-layer/usecases/crm/orders.ts` | `can.checkStock` and `can.refreshStock` on the order read |
| `src/app-layer/usecases/crm/stock-links.ts`, `schemas/crm/stock.schemas.ts` | The links list filtered by product |

## Decisions

- **The order says what may be read.** The panel offers each read only as
  the order's `can` says, computed with the brake and the connection in
  use, so the panel never offers a read the server would refuse.
- **Availability is read only when asked.** Opening an order does not ask
  the stock system; "Check stock" does, and the answer carries its time.
  A line with no figure (no answer, not linked, another unit) says why
  instead of showing zero.
- **An item is offered to one product.** A linked item offers only
  Unlink; linking it to another product would be refused as taken, so the
  page does not offer it.
- **The link dialog names the link it replaces.** It reads the chosen
  product's current link first; the server refuses a change made
  meanwhile, and the dialog then shows the link as it is and asks again
  under a new command id. A lost answer is sent again under the same id,
  which the server replays.
