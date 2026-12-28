# 2026-12-22 — ERP stock master data and purchasing set-up (Inflect Business P25.1a)

**Commit:** `feat(erp): stock master data, quantities and the inventory permission domain (Inflect Business P25.1a)`

## Design

What stock and purchasing stand on, before any stock is written:

```
ErpWarehouse ── ErpBin (STORAGE | QUARANTINE)
     └── ErpStockAuthority   who writes the stock, from when to when (U15)
ErpItem ── ErpItemStockRule        none | lot (+ expiry) | serial
     ├── ErpItemUnitConversion     1 box = 12 / 1 base units
     ├── ErpItemBarcode            code → item + unit
     └── ErpSupplierItemTerm       supplier's code, unit, minimum, lead time, price
ErpPurchasingPolicy                three-way match tolerances
```

- **Quantities** are canonical decimal text with at most six decimals, and are
  computed only in `src/lib/erp/quantity.ts`, in BigInt millionths. A
  conversion that would not come out exactly in the base unit's decimals is
  refused, never rounded.
- **One writer per warehouse at any time.** A new warehouse opens an EXTERNAL
  window in its own transaction, so ERP reads it as somebody else's stock. The
  trigger refuses any ERP window: the approved activation that opens one is
  P25.2a's, whose migration replaces that refusal. Windows never overlap and
  are closed once.
- **Nothing that a printed label means can change.** A unit's decimals, an
  item's base unit and kind, a bin's code and use, a conversion's ratio and a
  barcode's item are fixed by trigger. A conversion or a barcode is retired and
  written again; a conversion is not retired while a barcode or a supplier's
  terms count in it.
- **Permission domain `erp_inventory`**: `view`, `warehouse`, `purchasing`,
  `approve`, `manage`. OWNER and ADMIN hold all five, EDITOR the first three,
  READER and AUDITOR `view`. No API-key scope carries `approve`.
- The routes are `erp/inventory/…` and `erp/purchasing/…`; a scan is
  `GET erp/inventory/barcodes/{code}`, which answers the item, the unit and
  what that unit is worth in the base unit.

## Files

| File | Role |
|---|---|
| `prisma/schema/erp-inventory.prisma`, `erp-purchasing.prisma` | The eight tables |
| `prisma/migrations/20261223180000_erp_inventory_master` | Tables, guards, row-level security, grants |
| `prisma/migrations/20261223180500_erp_task_link_values` | `PURCHASE_ORDER`, `STOCK_EXCEPTION`, `REORDER_PROPOSAL` on `TaskLinkEntityType` |
| `src/lib/erp/quantity.ts`, `barcode.ts`, `stock-authority.ts` | Pure rules |
| `src/app-layer/usecases/erp/warehouses.ts`, `stock-items.ts`, `supplier-terms.ts` | Usecases |
| `src/app-layer/usecases/erp/policy.ts` | `assertErpInventory`, `assertErpInventoryPerson` |
| `src/lib/modules/gate.ts` | `MODULE_ROW_READ_KEYS`: which keys bind a module's rows |
| `src/app-layer/schemas/erp/inventory.schemas.ts` | Request bodies |

## Decisions

- **A module may bind its rows by more than one key.** The row policies read
  `app.held_modules`, and ERP was bound by the books' `view` alone, so an
  auditor or a warehouse worker holding only `erp_inventory.view` would have
  read nothing. ERP now binds for either `view` key and for the keys of the
  people who write under them, because a write-only API key's own insert is
  otherwise refused by the policy. The books' usecases still ask their own key.
- **One advisory lock per workspace for stock master data.** These are rare,
  small writes that refuse each other across tables (a conversion against
  barcodes and terms). One lock makes "read, decide, write" one step, so a race
  answers with a named 409 rather than a unique violation; the triggers and
  partial uniques are the backstop for any other writer.
- **A UPC-A is stored as the EAN-13 it is**, with a leading zero, because
  scanners report the same label either way. An EAN-8, UPC-A or EAN-13 with a
  wrong check digit is refused where it is typed; any other code is kept as
  given.
- **Freezing is not a status edit.** The columns exist, but an update here
  refuses a FROZEN warehouse: freezing and unfreezing carry their own approval
  and arrive with stock counts (P25.2b).
- **The stock reads carry the item's own label and unit and no price**, so
  `erp_inventory.view` needs no key of the books.
- **The purchasing policy starts at zero.** With none written, any difference
  between an order, a receipt and a bill is reviewed by a person.
- **Terms are a default, not a price list with history.** A purchase order will
  copy its price, so changing terms never changes an order already written; the
  audit trail holds what changed.
