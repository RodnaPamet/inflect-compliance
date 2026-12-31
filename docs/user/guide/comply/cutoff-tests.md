---
route: /t/[tenantSlug]/audits/inventory/cut-off
---

# {{ui:auditInventoryCutoff.title}}

In an audit firm's client workspace, this page lists the cut-off tests of an audit. A cut-off test takes the receipts and issues the client booked in the days either side of the period end, and asks of each one whether it was booked on the side of the period end where the goods really moved.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar and click **{{ui:auditInventory.readiness.toCutoff}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the tests | Everyone in the firm who can see this client's audits |
| Make one, check its documents, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

The cut-off tests of the audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditInventoryCutoff.list.name}} | Its number and the file of movements it reads |
| {{ui:auditInventoryCutoff.list.window}} | The period end and the days it looks at |
| {{ui:auditInventoryCutoff.list.checked}} | How many of its documents were checked |
| {{ui:auditInventoryCutoff.list.found}} | How many errors were found, and the net correction to the stock |
| {{ui:auditInventoryCount.conclusion.title}} | Whether it has a conclusion, and whether that was reviewed. One that no longer counts reads **{{ui:auditInventoryCutoff.list.setAside}}** |
| {{ui:auditInventoryCutoff.list.made}} | When |

## What you can do

- Click a row to open [the test](cutoff-test.md).
- Click **{{ui:auditInventoryCutoff.newAction}}** to [make one](cutoff-new.md).
