---
route: /t/[tenantSlug]/audits/inventory/comparison/[runId]
---

# A comparison

This page shows one count brought to the day of a stock list: each line with how it got there, what you decided about each difference, what it says of the whole, and your conclusion.

## Where to find it

On [{{ui:auditInventoryComparison.title}}](comparisons.md), click a comparison.

## Who can use it

| Action | Who |
| --- | --- |
| Read it | Everyone in the firm who can see this client's audits |
| Download it as Excel | People who do audit fieldwork, also after the audit is completed |
| Decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

## What you see

**{{ui:auditInventoryComparison.result.found}}.** How many lines fell into each group:

| Group | What it means |
| --- | --- |
| {{ui:auditInventoryComparison.outcome.SHORTAGE}} | Fewer at the list's day than the list says |
| {{ui:auditInventoryComparison.outcome.SURPLUS}} | More at the list's day than the list says |
| {{ui:auditInventoryComparison.outcome.EQUAL}} | The same as the list |
| {{ui:auditInventoryComparison.outcome.NOT_COMPARED}} | Could not be brought to the list's day, with the reason |

A count at the start of a day stands at the end of the day before. A count at the end of a day takes that day's movements first. Above the figures stand any warnings, the files of movements and the types you left out.

**{{ui:auditInventoryComparison.says.title}}.** When the list is the one the count was drawn from, the projected misstatement and its upper limit, worked out by the same rules as the count's results. Nothing is said while a drawn line could not be compared, and the page names those lines.

**{{ui:auditInventoryComparison.lines.title}}.** Choose a group under **{{ui:auditInventoryComparison.lines.show}}**. The largest difference is first.

**A line.** Click it to see how it was brought to the list's day and to decide what its difference is. A decision speaks of the difference in quantity: how much of it is no error. **{{ui:auditInventoryComparison.decision.ERROR}}** leaves all of it as an error.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review. When something is recorded in the count afterwards, the page says so, and the comparison should be made again.

## What you can do

- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}.** Tick rows in the table first. A row raised before shows where. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).

## What the result does not say

The program takes the client's movements as they are recorded. Whether they are true, and what the differences mean, is your judgement: it concludes nothing.
