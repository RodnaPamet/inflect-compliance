---
route: /t/[tenantSlug]/audits/inventory/valuation
---

# {{ui:auditInventoryValuation.title}}

In an audit firm's client workspace, this page lists the valuations of the client's stock. A valuation compares what each item is carried at in the client's stock list with what it can be sold for, with what was last paid for it, or with both. It does this for every item, not for a sample.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar and click **{{ui:auditInventoryValuation.all}}**. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:auditInventory.title}}** › **{{ui:auditInventoryValuation.title}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the valuations | Everyone in the firm who can see this client's audits |
| Download one as Excel | People who do audit fieldwork, also after the audit is completed |
| Make one, decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

**{{ui:auditDatasets.list.audit}}**, and the valuations of that audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditInventoryValuation.list.name}} | Its number |
| {{ui:auditInventoryValuation.list.stockList}} | The stock list it judged and the day of that list. **{{ui:auditInventoryValuation.list.someGroups}}** means that other groups were left out |
| {{ui:auditInventoryValuation.list.above}} | By how much, for how many items, and how many could be tested. Below it stand the differences against the last purchase and in the arithmetic of the list, if there are any. **{{ui:auditInventoryValuation.list.nothingTested}}** and **{{ui:auditInventoryValuation.list.notCompared}}** do not mean that there is no problem |
| {{ui:auditInventoryCount.conclusion.title}} | **{{ui:auditInventoryCount.conclusion.state.none}}**, **{{ui:auditInventoryCount.conclusion.state.notReviewed}}**, **{{ui:auditInventoryCount.conclusion.state.reviewed}}**, or **{{ui:auditInventoryCount.conclusion.state.outOfDate}}** when something was recorded after it. A valuation that no longer counts reads **{{ui:auditInventoryValuation.list.setAside}}** |
| {{ui:auditInventoryValuation.list.made}} | When, and by whom |

A sentence above the list says how many have no conclusion, how many conclusions were given before the last change and how many are not reviewed. Those set aside are left out of it.

{{ui:auditInventoryValuation.materials}}

## What you can do

- Click a row to open [the valuation](valuation.md).
- Click **{{ui:auditInventoryValuation.newAction}}** to [make one](valuation-new.md). Valuations are never added together. A new one does not undo what an earlier one showed.
