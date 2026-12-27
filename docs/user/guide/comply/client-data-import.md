---
route: /t/[tenantSlug]/audits/datasets/new
---

# Import a client's file

The page that turns a file the client sent into data of the audit. You say what the file is and which of its columns holds what; the page shows how the first rows are read before anything is stored.

## Where to find it

Click **{{ui:auditDatasets.importAction}}** beside a client's file on an accepted [evidence request](audit-evidence-request.md), or on the [{{ui:auditDatasets.title}}](client-data.md) page and then **{{ui:auditDatasets.choose.pick}}** beside a file.

## Who can use it

People who do audit fieldwork and may download evidence, in an audit firm's client workspace, while the audit is planned or in progress. Anybody else sees **{{ui:auditDatasets.importAccessTitle}}**.

## What you see

Opened without a file, the page lists the files the client sent on the audit's accepted requests. A file imported before says so, with a link to its data.

With a file, it has five parts:

- **{{ui:auditDatasets.new.fileSection}}**: the row with the column names, and the sheet of a workbook or the letters and separator of a CSV file. Rows above the column names are left out.
- **{{ui:auditDatasets.new.whatSection}}**: what the file is, its name, and the days it covers. A stock list and a price list are as at one day.
- **{{ui:auditDatasets.new.columnsSection}}**: the column for each field, with the first values under it. The needed fields come first. For stock movements, it first asks how the file says what came in and what went out.
- **{{ui:auditDatasets.new.readSection}}**: only what the file leaves open, such as the currency, whether amounts include VAT, and how dates and decimals are written.
- **{{ui:auditDatasets.new.sampleSection}}**: ten rows as the import will read them (three on a phone, those that would be refused first), with what is wrong beside a row that would be refused.

Beside **{{ui:auditDatasets.new.start}}** the page says what is still needed.

## What you can do

Answer the questions and click **{{ui:auditDatasets.new.start}}**. You are taken to the page of [the import](client-data-detail.md). Nothing is stored before that, and nothing is ever converted: amounts stay in the currency of the file.

For the steps in order, see [Import the client's data](../../how-to/audit-firm/import-client-data.md).
