---
route: /t/[tenantSlug]/audits/datasets/[datasetId]
---

# One import

The page of one import of a client's file: how far it is, what is in it, or why nothing was imported.

## Where to find it

Click a row on the [{{ui:auditDatasets.title}}](client-data.md) page. You also arrive here after you click **{{ui:auditDatasets.new.start}}**.

## Who can use it

Everyone in the firm who can see this client's audits. The list of refused rows, which holds values from the client's file, is shown only to people who may import.

## What you see

**While it runs**, which of its two steps it is at, how far, and when it goes on if it waits. You can leave the page: the import goes on, and whoever started it gets a notification when it ends. **{{ui:auditDatasets.detail.stop}}** ends it and imports nothing.

**When it is {{ui:auditDatasets.status.COMPLETE}}**:

- **{{ui:auditDatasets.detail.totals}}**: how many rows, and their quantity and value where the file has them. A field the file does not have reads **{{ui:auditDatasets.detail.notInFile}}**. Rows left out are counted, with the reason.
- Under the totals, whether the data is added up by item and by month. Later audit work reads these summaries instead of every row. They are made by themselves after the import, in a few minutes. Those of a stock list are what the [{{ui:auditInventory.title}}](inventory.md) page shows. If they are late or could not be made, the page says so, and the data itself can still be read. When every try has failed, {{ui:roles.audit.OWNER}} and {{ui:roles.audit.ADMIN}} see **{{ui:auditDatasets.detail.summaryAgain}}**.
- **{{ui:auditDatasets.detail.firstRows}}**: every row, with its number in the file, fifty at a time.
- **{{ui:auditDatasets.detail.columns}}**: which fields the file has, with how many cells are empty, and which it does not have.
- **{{ui:auditDatasets.detail.about}}**: the request and the file it came from, who imported it, and a fingerprint. The same data always has the same fingerprint, so it shows that nothing was changed since.

**When its request was reopened later**, a notice at the top says **{{ui:auditDatasets.reopened.title}}**, with the day and a link to the request. The same notice is on every test count, valuation, calculation of slow-moving stock, margin, comparison and cut-off test made from this data, on the [{{ui:auditInventory.title}}](inventory.md) page, and in the Excel file of each of them that has one. Nothing is stopped or changed by it:

- While the request is not accepted, the notice says when it was last sent back to the client, or when it was cancelled. Look at the request to see why.
- Once it is accepted again, the notice stays only if the client added a file or a link since the import. The page cannot tell whether that replaces this file, so look at it. If it does, import the new file and do the work again from it.
- If the request is accepted again with nothing added, or with the very same file, the notice goes away.

**When it is {{ui:auditDatasets.status.REFUSED}}**, nothing was imported. **{{ui:auditDatasets.detail.whatIsWrong}}** groups the mistakes, and **{{ui:auditDatasets.detail.refusedList}}** shows each one with its row, its column and the value in the file.

## What you can do

- **{{ui:auditDatasets.detail.changeAndRetry}}** opens the import page with everything you answered filled in.
- **{{ui:auditDatasets.detail.download}}** saves the refused rows as a CSV file, up to 10,000 of them, so you can tell the client what to correct.
- **{{ui:auditDatasets.detail.remove}}** takes an attempt that did not work off the list.
- **{{ui:auditDatasets.detail.delete}}** deletes the imported rows for good, with the summaries made from them. Only {{ui:roles.audit.OWNER}} and {{ui:roles.audit.ADMIN}} can, and not once the audit is completed. A record of the data stays in the list.
- **{{ui:auditDatasets.detail.removeRows}}** appears once the audit is completed and the summaries are ready, for the same people. It deletes the rows for good, to make room for new data, and keeps the totals, the summaries and the fingerprint. The question says whether the client's file is still there. The page then says who removed the rows and when, and, once the audit is open again, how to have them back.

An attempt that is on the page because the very same data is in the audit already links to that data instead. If the rows of that data were removed since, the page says so and offers **{{ui:auditDatasets.detail.tryAgain}}**.
