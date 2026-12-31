---
route: /t/[tenantSlug]/audits/inventory/ageing
---

# {{ui:auditInventoryAgeing.title}}

In an audit firm's client workspace, this page lists the ageings of the client's stock. An ageing says, for every item of a stock list, how long it has not moved and how many years of stock it holds. It does this for every item, not for a sample.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar and click **{{ui:auditInventory.ageings}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the ageings | Everyone in the firm who can see this client's audits |
| Download one as Excel | People who do audit fieldwork, also after the audit is completed |
| Make one, decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

The ageings of the audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditInventoryAgeing.list.name}} | Its number |
| {{ui:auditInventoryAgeing.list.stockList}} | The stock list it aged, the day of that list, and where the dates came from: **{{ui:auditInventoryAgeing.list.fromMovements}}** or **{{ui:auditInventoryAgeing.list.fromList}}** |
| {{ui:auditInventoryAgeing.list.found}} | How many items, of what value, were not issued for long and were slow-moving |
| {{ui:auditInventoryCount.conclusion.title}} | Whether it has a conclusion, and whether that was reviewed. One that no longer counts reads **{{ui:auditInventoryAgeing.list.setAside}}** |
| {{ui:auditInventoryAgeing.list.made}} | When, and by whom |

## What you can do

- Click a row to open [the ageing](ageing.md).
- Click **{{ui:auditInventoryAgeing.newAction}}** to [make one](ageing-new.md).
