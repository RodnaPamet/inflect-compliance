---
route: /t/[tenantSlug]/audits/inventory/comparison
---

# {{ui:auditInventoryComparison.title}}

In an audit firm's client workspace, this page lists the test counts that were brought to the day of a stock list. A count made on another day than the list's, a few days before the year end or after it, says nothing about that day until the movements in between are added or taken away. A comparison does this line by line.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar and, beside the test count, click **{{ui:auditInventory.readiness.toComparisons}}**. On a count whose lines were counted on another day, its results also offer **{{ui:auditInventoryCount.results.toComparison}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the comparisons | Everyone in the firm who can see this client's audits |
| Download one as Excel | People who do audit fieldwork, also after the audit is completed |
| Make one, decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

The comparisons of the audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditInventoryComparison.list.name}} | Its number |
| {{ui:auditInventoryComparison.list.count}} | The count it brought to another day. It says so when something was recorded in the count since |
| {{ui:auditInventoryComparison.list.stockList}} | The stock list and its day. It says so when the list is not the one the count was drawn from |
| {{ui:auditInventoryComparison.list.found}} | How many lines show a shortage or a surplus, and how many could not be compared |
| {{ui:auditInventoryCount.conclusion.title}} | Whether it has a conclusion, and whether that was reviewed. One that no longer counts reads **{{ui:auditInventoryComparison.list.setAside}}** |
| {{ui:auditInventoryComparison.list.made}} | When, and by whom |

## What you can do

- Click a row to open [the comparison](comparison.md).
- Click **{{ui:auditInventoryComparison.newAction}}** to [make one](comparison-new.md).
