---
route: /t/[tenantSlug]/erp
---

# {{ui:modules.names.ERP}} in the main search

The main search finds items, orders, ledger accounts and fixed assets from any page.

## Where to find it

Press **Ctrl+K** (on a Mac, **⌘K**), or tap the magnifying glass at the top of the screen on a phone. Type at least two characters.

## Who can use it

What you find depends on what you may read in {{ui:modules.names.ERP}}:

- If you may read the stock: items, sales orders and purchase orders.
- If you may read the books: ledger accounts and fixed assets.

If you may read neither, the search shows nothing from {{ui:modules.names.ERP}}.

## What you can type

| Group | What finds it | What opens |
| --- | --- | --- |
| {{ui:commandPalette.moduleKinds.ERP.item}} | The name or the code, or part of one. A whole barcode | The item's stock |
| {{ui:commandPalette.moduleKinds.ERP.salesOrder}} | The number (`ES-0012`, or only `12`), the customer's name, or the customer's own order number typed whole | The order |
| {{ui:commandPalette.moduleKinds.ERP.purchaseOrder}} | The number (`PO-0012`, or only `12`), or the supplier's name | The order |
| {{ui:commandPalette.moduleKinds.ERP.account}} | The start of the account's number, or part of its name | The account |
| {{ui:commandPalette.moduleKinds.ERP.asset}} | The number (`A-12`), or part of the name | The asset |

Capital letters make no difference.

A customer's or a supplier's name finds their orders, the newest first. The search has no result for the customer or supplier alone.

## What you see

Each group shows at most five results. What you typed whole comes first. If more match, a line under the results says so: type more to narrow them down.

The search never shows a price, an amount or a quantity. It never finds employees, pay, sick leave, bank accounts or payments: open their own pages for those.

The buttons under the search box filter the other results. While one of them is on, {{ui:modules.names.ERP}} is not searched.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:commandPalette.noResults}} | Nothing you may see matches | Type less of the name, or the whole number |
| {{ui:commandPalette.searchFailed}} | One of the searches did not answer | Try again in a moment |
