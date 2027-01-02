---
route: /t/[tenantSlug]/audits/inventory
---

# {{ui:auditInventory.title}}

In an audit firm's client workspace, the {{ui:auditInventory.title}} page shows the items of the client's stock list, whether that list agrees with the accounts, and what the data in the audit is enough for.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar, under {{ui:nav.audits}}. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:auditInventory.title}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the page, search it and open an item | Everyone in the firm who can see this client's audits |
| Record the balance in the accounts | People who do audit fieldwork, while the audit is planned or in progress |
| Ask the client for what is missing | People who do audit fieldwork |

The page exists only in an audit firm's client workspaces. The client's own people never see it.

## What you see

**{{ui:auditDatasets.list.audit}}** and, when the audit has more than one, **{{ui:auditInventory.list}}**. The page opens on the newest audit that is still open and on its newest stock list.

**{{ui:auditInventory.ledger.title}}.** Three figures: the total of the list, the balance in the accounts, and the difference between them. Until somebody records the balance it reads **{{ui:auditInventory.ledger.notAgreed}}**. The difference is always the list less the accounts, and a sentence says which of the two is lower. It stops nothing. A list has more decimals than an account, so the two agree when they are equal to two decimals; the exact difference is still shown. If some rows of the list have no value, the page says how many and shows them with **{{ui:auditInventory.ledger.showMissing}}**. Until those rows have a value, equal figures are called equal so far, not agreed. Open **{{ui:auditInventory.ledger.details}}** for the accounts, the trial balance, the explanation, who recorded it, and any earlier records.

**{{ui:auditDatasets.reopened.title}}.** Shown when the request the list came from was reopened after the import. See [One import](client-data-detail.md).

**Test counts without a conclusion.** If the audit has test counts, a sentence says how many have no conclusion, how many conclusions were given before the last change, and how many are not reviewed. It stops nothing, and it stays after the audit is completed.

**What the newest valuation found.** If the list was valued, the page says how many items are carried above what they can be sold for and by how much, and how many were not tested. The same sentence as for test counts says how many valuations have no conclusion or review.

**What the data is enough for.** Open the line under the figures to see the four pieces of inventory work: {{ui:auditInventory.procedure.COUNT}}, {{ui:auditInventory.procedure.VALUATION}}, {{ui:auditInventory.procedure.SLOW_MOVING}} and {{ui:auditInventory.procedure.CUT_OFF}}. Each says whether the audit's data is enough for it. If something is missing, also when only a part of the work can be done without it, it says what, with a link to a request that asks the client for it. A column that is blank on every row counts as missing. {{ui:auditInventory.procedure.COUNT}} can be done now, on the [{{ui:auditInventoryCount.title}}](test-counts.md) page, and {{ui:auditInventory.procedure.VALUATION}} on the [{{ui:auditInventoryValuation.title}}](valuations.md) page. The pages for the other two come later; this shows what to collect meanwhile.

**The items**, one row each, fifty at a time:

| Column | What it shows |
| --- | --- |
| {{ui:auditDatasets.field.itemName}} | The name in the client's file, or the code where there is none |
| {{ui:auditDatasets.field.itemCode}} | The code, exactly as the client writes it |
| {{ui:auditDatasets.field.productGroup}} | The group in the client's file |
| {{ui:auditDatasets.field.quantity}} | Added up over all the item's rows. **{{ui:auditInventory.item.severalUnits}}** means that its rows cannot be added |
| {{ui:auditInventory.item.value}} | Added up over all its rows. **{{ui:auditInventory.item.noValue}}** is not zero: the file gives none |
| {{ui:auditInventory.item.unitCost}} | The value divided by the quantity. The page works it out; the client's own cost is in the item's rows. There is none when some rows have no value, when the rows are in several units, or when the quantity is not above zero |
| {{ui:auditInventory.testCount}} | Shown once the audit has a test count: whether the item was counted and had a difference, and whether a decision explains all of it. A count that was set aside is left out |

A code is one item only where it is written the same way. `00123` and `123` are two items, and so are `a1` and `A1`. A Cyrillic `А` and a Latin `A` look the same and are not.

On a phone each item is a card with its name, code, quantity and value. The rest is on the item's own sheet.

## What you can do

- **Search.** Type the beginning of a code, or at least three letters from anywhere in a name. In a list of more than 200,000 rows the names are searched only when you click **{{ui:auditInventory.search.names}}**. If nothing is found, the page tries the code with the letters that look the same in Cyrillic and in Latin, and says so.
- **Filter.** Under **{{ui:common.ui.filter}}**, choose a **{{ui:auditInventory.filters.group}}**, or **{{ui:auditInventory.filters.look}}**: {{ui:auditInventory.look.COST_MISSING}}, {{ui:auditInventory.look.ZERO_QUANTITY}}, {{ui:auditInventory.look.BELOW_ZERO}} or {{ui:auditInventory.look.SEVERAL_UNITS}}. Beside each choice is how many items it finds.
- **Order.** **{{ui:auditInventory.order.code}}** or **{{ui:auditInventory.order.value}}**. By value you can go through the 10,000 largest; to see others, search or choose a group.
- **Open an item.** Click its name or its row. Beside the list you see its figures, its rows in the client's file with their row numbers, and what the audit's other data says about the same code: the last receipt, issue or sale, and the last cost or price.
- **{{ui:auditInventory.testCounts}}.** Click it at the top of the page to draw a sample of the list and count it. See [Count a client's stock](../../how-to/audit-firm/count-the-stock.md). The sheet of an item that is in a test count says what was counted in each place, the difference, and what you decided about it.
- **{{ui:auditInventoryValuation.all}}.** Click it at the top of the page to compare the list with what the goods can be sold for. See [Value a client's stock](../../how-to/audit-firm/value-the-stock.md). The sheet of an item says what each valuation found of it and what you decided.
- **{{ui:auditInventory.ledger.record}}.** See [Check the client's stock list](../../how-to/audit-firm/check-the-stock-list.md).
- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}.** Tick items that show one of the looks, or use the two buttons beside a difference to the accounts. An item raised from any of the audit's work shows where. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).

The address keeps the audit, the list, the search, the filters, the order and the open item, also when you did not choose them yourself. Send a colleague the link and they see the same page, even after a newer list is imported.
