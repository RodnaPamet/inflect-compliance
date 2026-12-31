# Bring a count to the year end

You counted the client's stock on another day than the day of its stock list. You bring each line to the list's day through the client's movements, decide about each difference, and conclude. The page works out the figures. The judgement is yours.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The count's lines are entered. See [Count a client's stock](count-the-stock.md).
- The client's stock movements are imported for every day between the count and the list. See [Import the client's data](import-client-data.md).

## Make the comparison

1. Open the count's results and click **{{ui:auditInventoryCount.results.toComparison}}**, or open **{{ui:nav.inventory}}** and click **{{ui:auditInventory.readiness.toComparisons}}**, then **{{ui:auditInventoryComparison.newAction}}**.
2. Check the count and the stock list. Keep the list the count was drawn from if you want it to say something of the whole.
3. Check the files of movements.
4. Tick the movement types that only record the count's own differences in the books. Ask the client what each type means.
5. Click **{{ui:auditInventoryComparison.form.make}}**.

## Read the result

1. Read the warnings first. A file without movement types cannot leave out a correction made after the count.
2. Read **{{ui:auditInventoryComparison.outcome.NOT_COMPARED}}** and the reason for each. Correct a wrong day under the count's places and compare again.
3. Read **{{ui:auditInventoryComparison.outcome.SHORTAGE}}** and **{{ui:auditInventoryComparison.outcome.SURPLUS}}**.

## Decide about each difference

1. Click a line and read how it was brought to the list's day.
2. Choose what the difference is, for example **{{ui:auditInventoryComparison.decision.GOODS_IN_TRANSIT}}**, and how much of it is no error.
3. Say how you know in the note.

## Conclude and keep it for the file

Write your conclusion under **{{ui:auditInventoryCount.conclusion.title}}**. A partner or a manager who did not write it reviews it. Click **{{ui:auditInventoryComparison.result.excel}}** for a file with the choices, every line, every decision and every conclusion.
