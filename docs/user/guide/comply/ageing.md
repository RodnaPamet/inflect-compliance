---
route: /t/[tenantSlug]/audits/inventory/ageing/[runId]
---

# An ageing

This page shows what one ageing found, the dates each item was aged from, what you decided about each item, and your conclusion.

## Where to find it

On [{{ui:auditInventoryAgeing.title}}](ageings.md), click an ageing.

## Who can use it

| Action | Who |
| --- | --- |
| Read it | Everyone in the firm who can see this client's audits |
| Download it as Excel | People who do audit fieldwork, also after the audit is completed |
| Decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

## What you see

**{{ui:auditInventoryAgeing.result.found}}.** How many items, of what value, were found in each group:

| Group | What it means |
| --- | --- |
| {{ui:auditInventoryAgeing.outcome.OBSOLETE}} | Not issued for at least the longer threshold |
| {{ui:auditInventoryAgeing.outcome.SLOW}} | Not issued for at least the shorter threshold |
| {{ui:auditInventoryAgeing.outcome.MANY_YEARS_OF_STOCK}} | Issued, but the quantity on hand lasts longer than your limit |
| {{ui:auditInventoryAgeing.outcome.NOT_TESTED}} | Could not be aged, with the reason |

Beside the figures stand the choices it was made with, the days the movements cover, and any warning. "At least" before an age means the movements do not reach back further: the item may be older.

**{{ui:auditInventoryAgeing.lines.title}}.** Choose a group under **{{ui:auditInventoryAgeing.lines.show}}**. The largest value is first. Each row shows both dates, the last issue and the last movement of any kind, so you can see an item that only arrived.

**An item.** Click it to see how its age was worked out and to decide what it is. A decision speaks of the item's value: how much of it needs no writing down. **{{ui:auditInventoryAgeing.decision.ERROR}}** leaves all of it as needing a write-down.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review.

## What you can do

- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}.** Tick rows in the table first. A row raised before shows where. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).

## What the result does not say

The program finds goods that do not move. Whether they must be written down is your judgement: it concludes nothing.
