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
| {{ui:auditInventoryValuation.result.tested}} | The value of the items that could be compared, out of all of them |
| {{ui:auditInventoryValuation.result.sold}} | From sales: what the quantity that was really sold is carried at. The rest of the quantity was not sold in those days. A price list cannot show this |
| {{ui:auditInventoryValuation.result.above}} | The differences added up, item by item. An item with a good price never makes up for one with a bad price |
| {{ui:auditInventoryValuation.result.aboveCost}} | The same, against the last purchase |
| {{ui:auditInventoryValuation.result.own}} | Rows in which quantity by unit cost is not the amount |

Below them:

- the differences that are too small to be listed, added up;
- **{{ui:auditInventoryValuation.result.signs}}**: for example items of which few were sold, or with a lower price after the day of the list;
- **{{ui:auditInventoryValuation.result.notTested}}**: with the number of items and their value for each reason. An item that was not tested is not an item without a problem;
- **{{ui:auditInventoryValuation.result.damaged}}**: goods of this list that a test count found damaged. Nothing is worked out from it.

**{{ui:auditInventoryValuation.lines.title}}.** Choose under **{{ui:auditInventoryValuation.lines.show}}** what to look at. The largest difference is first. If there are very many, only the largest are listed; the figures above are of all of them.

**An item.** Click it. **{{ui:auditInventoryValuation.step.title}}** shows the figure from the client's file and then each thing that was done to it, one line each, so that you can do it again with a calculator. Below are your decision and earlier decisions.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review.

**{{ui:auditInventoryValuation.others.title}}.** What the others found, also those set aside.

## What the result does not say

- It says that an item is carried above what it can be sold for. Whether something has to be written down is for you to judge.
- It speaks only of the items that were tested, at the prices and costs you chose.
- {{ui:auditInventoryValuation.materials}}

## What you can do

- See [Value a client's stock](../../how-to/audit-firm/value-the-stock.md) for the steps.
- **{{ui:auditInventoryValuation.result.excel}}** downloads everything, with the numbers in full.
- **{{ui:auditInventoryValuation.aside.action}}** when the data or a choice was wrong. It cannot be taken back. The client data it was made from can then be deleted.
