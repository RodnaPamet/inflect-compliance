---
route: /t/[tenantSlug]/audits/inventory/valuation/[runId]
---

# A valuation

This page shows what one valuation found, how each figure was worked out, what you decided about each difference, and your conclusion.

## Where to find it

On [{{ui:auditInventoryValuation.title}}](valuations.md), click a valuation.

## Who can use it

| Action | Who |
| --- | --- |
| Read it | Everyone in the firm who can see this client's audits |
| Download it as Excel | People who do audit fieldwork, also after the audit is completed |
| Decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

## What you see

**{{ui:auditInventoryValuation.result.found}}.**

| Figure | What it means |
| --- | --- |
| {{ui:auditInventoryValuation.result.tested}} | The value of the items that could be compared, out of all that are carried above zero. Items carried below zero, and items without a value, are told apart below and are in no percentage |
| {{ui:auditInventoryValuation.result.sold}} | From sales: what the quantity sold and not returned is carried at. The rest of the quantity was not sold in those days. If the days are from before the stock list, the page says so: such sales show a price, but not that these goods were sold. A price list cannot show this |
| {{ui:auditInventoryValuation.result.above}} | The differences added up, item by item. An item with a good price never makes up for one with a bad price |
| {{ui:auditInventoryValuation.result.aboveCost}} | The same, against the last purchase. To be above it is often normal, because transport, customs and earlier purchases at other prices are part of the cost too |
| {{ui:auditInventoryValuation.result.own}} | Items for which quantity by unit cost is not the amount, their rows added together |

Below them:

- the differences that are too small to be listed, added up, and what counts only as rounding;
- **{{ui:auditInventoryValuation.result.signs}}**: notes for each comparison, for example items of which few were sold, or with a lower price after the day of the list. An item with such a note and no difference can be listed too, under **{{ui:auditInventoryValuation.outcome.MARKED}}**;
- **{{ui:auditInventoryValuation.result.notTested}}**: with the number of items and their value for each reason. "At least" stands before a value of which a part is not known. An item that was not tested is not an item without a problem;
- **{{ui:auditInventoryValuation.result.damaged}}**: goods of this list that a test count found damaged. Nothing is worked out from it.

**{{ui:auditInventoryValuation.lines.title}}.** Choose under **{{ui:auditInventoryValuation.lines.show}}** what to look at. The largest difference is first. If there are very many, only the largest are listed; the figures above are of all of them. Under **{{ui:auditInventoryValuation.lines.which}}** you can choose only those without a decision.

**An item.** Click it. **{{ui:auditInventoryValuation.step.title}}** shows the figure from the client's file and then each thing that was done to it, one line each, so that you can do it again with a calculator. For the arithmetic of the list it shows the rows, the quantity, the unit cost and the amount. From sales it also shows what was returned, what was cancelled, and credit notes on the price alone. Below are your decision and earlier decisions.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review. If something was recorded after the conclusion, the page says what and by whom.

**{{ui:auditInventoryValuation.others.title}}.** What the others found, also those set aside.

## What the result does not say

- It says that an item is carried above what it can be sold for. Whether something has to be written down is for you to judge.
- It speaks only of the items that were tested, at the prices and costs you chose. A note above the figures says what the import noticed about a file, for example prices in lev from after the change to the euro.
- {{ui:auditInventoryValuation.materials}}

## What you can do

- See [Value a client's stock](../../how-to/audit-firm/value-the-stock.md) for the steps.
- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}.** Tick rows in the table first. A row raised before shows where. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).
- **{{ui:auditInventoryValuation.result.excel}}** downloads everything, with the numbers in full.
- **{{ui:auditInventoryValuation.aside.action}}** when the data or a choice was wrong. It cannot be taken back. The client data it was made from can then be deleted.
