---
route: /t/[tenantSlug]/audits/datasets
---

# {{ui:auditDatasets.title}}

In an audit firm's client workspace, the {{ui:auditDatasets.title}} page lists the client's files your firm has imported into an audit: stock, movements, sales, purchase costs and prices. It also lists the imports that are still running and the attempts that did not work.

## Where to find it

Open **{{ui:nav.audits}}** in the sidebar, then **{{ui:audits.hub.clientData}}** in the **{{ui:common.ui.viewsMenu}}** menu. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:auditDatasets.title}}**.

## Who can use it

| Action | Who |
| --- | --- |
| See the list and open an import | Everyone in the firm who can see this client's audits |
| Import a file | People who do audit fieldwork and may download evidence |
| Remove an attempt that did not work | People who do audit fieldwork |
| Delete data that was imported | {{ui:roles.audit.OWNER}} and {{ui:roles.audit.ADMIN}} |

The page exists only in an audit firm's client workspaces. The client's own people never see it.

## What you see

**{{ui:auditDatasets.list.audit}}.** The audit whose data is listed. The page opens on the newest audit that is still open; choose another to see its data.

**The table**, newest first, one row per import:

| Column | What it shows |
| --- | --- |
| {{ui:auditDatasets.list.name}} | The name it was given |
| {{ui:auditDatasets.list.kind}} | {{ui:auditDatasets.kind.STOCK_LIST}}, {{ui:auditDatasets.kind.STOCK_MOVEMENTS}}, {{ui:auditDatasets.kind.SALES_LINES}}, {{ui:auditDatasets.kind.PURCHASE_COSTS}} or {{ui:auditDatasets.kind.PRICE_LIST}} |
| {{ui:auditDatasets.list.period}} | The days it covers, or the one day it is as at |
| {{ui:auditDatasets.list.rows}} | How many rows were imported. A dash means none were; **{{ui:auditDatasets.list.rowsRemoved}}** under it means they were removed later |
| {{ui:auditDatasets.list.status}} | How far it is, or how it ended |
| {{ui:auditDatasets.detail.started}} | Who imported it |
| {{ui:auditDatasets.list.at}} | When it was started |

While an import runs, the list brings itself up to date.

## What you can do

Click **{{ui:auditDatasets.importAction}}** to choose one of the files the client sent on this audit's accepted requests. See [Import a client's file](client-data-import.md). The button is not there for a completed or cancelled audit.

Click a row to open the import. See [One import](client-data-detail.md).

The items of a stock list have a page of their own, [{{ui:auditInventory.title}}](inventory.md).
