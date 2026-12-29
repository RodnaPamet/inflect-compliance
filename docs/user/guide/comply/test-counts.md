---
route: /t/[tenantSlug]/audits/inventory/counts
---

# {{ui:auditInventoryCount.title}}

In an audit firm's client workspace, this page lists the counts of the client's goods that the auditor makes. They do not replace the inventory count the client makes.

## Where to find it

Open **{{ui:nav.inventory}}** in the sidebar and click **{{ui:auditInventory.testCounts}}**. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:auditInventory.title}}** › **{{ui:auditInventoryCount.title}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the counts | Everyone in the firm who can see this client's audits |
| Print them and download them as Excel | People who do audit fieldwork, also after the audit is completed |
| Begin a count, count, correct, decide and conclude | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

The client's own people never see it.

## What you see

**{{ui:auditDatasets.list.audit}}**, and the counts of that audit, the newest first:

| Column | What it shows |
| --- | --- |
| {{ui:auditInventoryCount.list.name}} | Its number and name |
| {{ui:auditInventoryCount.list.state}} | **{{ui:auditInventoryCount.state.counting}}** while a line has no answer, **{{ui:auditInventoryCount.state.counted}}** after that, or **{{ui:auditInventoryCount.state.setAside}}** |
| {{ui:auditInventoryCount.list.progress}} | How many of its lines were counted or could not be |
| {{ui:auditInventoryCount.conclusion.title}} | **{{ui:auditInventoryCount.conclusion.state.none}}**, **{{ui:auditInventoryCount.conclusion.state.notReviewed}}**, **{{ui:auditInventoryCount.conclusion.state.reviewed}}**, or **{{ui:auditInventoryCount.conclusion.state.outOfDate}}** when something was recorded after it |
| {{ui:auditInventoryCount.list.method}} | {{ui:auditInventoryCount.method.VALUE}}, {{ui:auditInventoryCount.method.RANDOM}} or {{ui:auditInventoryCount.method.NO_LIST}} |
| {{ui:auditInventoryCount.list.countedOn}} | The day of the count, and whether it stands for the start or the end of that day |

A sentence above the list says how many counts have no conclusion, how many conclusions were given before the last change and how many are not reviewed. It stays after the audit is completed. Counts that were set aside are left out.

## What you can do

- Click a row to open [the count](test-count.md).
- Click **{{ui:auditInventoryCount.newAction}}** to [begin one](test-count-new.md). An audit holds up to 50, those set aside included.
