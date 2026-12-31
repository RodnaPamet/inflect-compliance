# Find slow-moving stock

You find the items of a client's stock that have not been issued for a long time, decide about each, and conclude. The page works out the dates and the figures. The judgement is yours.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The client's stock list is imported. See [Import the client's data](import-client-data.md).
- The client's stock movements are imported too, for at least a year up to the day of the list. Without them, the list's own date of the last movement can be used, but it cannot tell goods that arrived from goods that sold.

## Make the ageing

1. Open **{{ui:nav.inventory}}** in the sidebar, click **{{ui:auditInventory.ageings}}**, and then **{{ui:auditInventoryAgeing.newAction}}**.
2. Check the stock list and choose the product groups.
3. Under **{{ui:auditInventoryAgeing.form.from}}**, choose **{{ui:auditInventoryAgeing.form.source.MOVEMENTS}}** and the files of movements.
4. Tick the movement types that are no purchase, use or sale: count adjustments, write-offs, returns from customers. Ask the client what each type means.
5. Look at the thresholds and change what does not fit this client's goods.
6. Click **{{ui:auditInventoryAgeing.form.make}}**.

## Read the result

1. Read the warnings first. A warning about the sign of movements means a transfer between warehouses may look like an issue.
2. Read **{{ui:auditInventoryAgeing.outcome.OBSOLETE}}** and **{{ui:auditInventoryAgeing.outcome.SLOW}}**. An age with "at least" may be longer.
3. Read **{{ui:auditInventoryAgeing.outcome.NOT_TESTED}}** and look at those items yourself.

## Decide about each item

1. Click an item and read both dates.
2. Choose what it is, for example **{{ui:auditInventoryAgeing.decision.SOLD_SINCE}}** or **{{ui:auditInventoryAgeing.decision.KEPT_ON_PURPOSE}}**, and how much of its value needs no writing down.
3. Say how you know in the note.

## Conclude and keep it for the file

Write your conclusion under **{{ui:auditInventoryCount.conclusion.title}}**. A partner or a manager who did not write it reviews it. Click **{{ui:auditInventoryAgeing.result.excel}}** for a file with the choices, the figures, every item, every decision and every conclusion.
