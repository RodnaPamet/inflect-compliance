---
route: /t/[tenantSlug]/audits/profitability
---

# {{ui:auditProfitability.title}}

In an audit firm's client workspace, this page lists the margins worked out in an audit. A margin says, for every product in the client's sales, what it sold for, what it cost and what was left, in each period. It reads every line of the file, not a sample.

## Where to find it

Click **{{ui:nav.profitability}}** in the sidebar.

## Who can use it

| Action | Who |
| --- | --- |
| See the margins | Everyone in the firm who can see this client's audits |
| Download one as Excel or PDF | People who do audit fieldwork, also after the audit is completed |
| Make one, decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

The margins of the audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditProfitability.list.name}} | Its number. **{{ui:auditProfitability.reconcile.listDiffers}}** beside it means a figure does not reconcile to the sales file: open it before you rely on it. One that no longer counts reads **{{ui:auditProfitability.list.setAside}}** |
| {{ui:auditProfitability.list.sales}} | The sales it read, the periods, and whether it took costs from purchases or read only some product groups |
| {{ui:auditProfitability.list.figures}} | The revenue and the margin of the whole |
| {{ui:auditProfitability.list.made}} | When, and by whom |

## What you can do

- Click a row to open [the margin](margin.md).
- Click **{{ui:auditProfitability.newAction}}** to [work one out](margin-new.md).
