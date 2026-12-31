# Test the cut-off of the stock

You check whether the receipts and issues booked near the period end were booked on the side of it where the goods really moved. The page works out what the errors come to. The judgement is yours.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The client's stock movements are imported, with their document numbers, for the days either side of the period end. See [Import the client's data](import-client-data.md).

## Make the test

1. Open **{{ui:nav.inventory}}**, click **{{ui:auditInventory.readiness.toCutoff}}**, then **{{ui:auditInventoryCutoff.newAction}}**.
2. Choose the file of movements.
3. Check the period end. Keep 7 days each side, or change it. Choose the count if the stock was counted away from the period end.
4. Click **{{ui:auditInventoryCutoff.form.make}}**.

## Check the documents

1. Read the warnings first. A file with nothing after the period end cannot show what was booked too late.
2. Open each document, nearest the period end first, and type the day its goods moved, as the delivery note or the goods received note shows.
3. For a document you found on paper, click **{{ui:auditInventoryCutoff.paper.action}}**.
4. Read **{{ui:auditInventoryCutoff.last.title}}** and **{{ui:auditInventoryCutoff.missing.title}}**, and ask the client about what they show.

## Conclude

Write your conclusion under **{{ui:auditInventoryCount.conclusion.title}}**. A partner or a manager who did not write it reviews it. If something is checked afterwards, the conclusion has to be given again.
