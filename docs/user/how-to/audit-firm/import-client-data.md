# Import the client's data

When a client sends a file with rows, such as a stock list or a year of sales, you can import it into the audit. The rows are then kept with the audit as data: checked, counted and totalled. The file itself stays where it was, as evidence.

An import takes the whole file or nothing. If one row cannot be read, nothing is imported and you get a list of every such row, so a total in the audit never has a hole nobody knows about.

## Before you start

- You need to do fieldwork on this client and be allowed to download evidence.
- The client sent the file on an evidence request, and your firm accepted it. See [Review the client's answers](review-client-answers.md).
- The audit is planned or in progress.
- The file is an Excel workbook (.xlsx) or a CSV file with a row of column names, and has at most 100,000 rows. An Excel file can be up to 50 MB.
- Know what the file is meant to be and which days it covers. It can be one of five things:

| What it is | What it needs |
| --- | --- |
| {{ui:auditDatasets.kind.STOCK_LIST}} | {{ui:auditDatasets.field.itemCode}} and {{ui:auditDatasets.field.quantity}}, as at one day |
| {{ui:auditDatasets.kind.STOCK_MOVEMENTS}} | {{ui:auditDatasets.field.itemCode}}, {{ui:auditDatasets.field.onDate}}, {{ui:auditDatasets.field.quantity}}, and whether it came in or went out |
| {{ui:auditDatasets.kind.SALES_LINES}} | {{ui:auditDatasets.field.itemCode}}, {{ui:auditDatasets.field.onDate}}, {{ui:auditDatasets.field.quantity}}, and {{ui:auditDatasets.field.salesAmount}} or {{ui:auditDatasets.field.unitPrice}} |
| {{ui:auditDatasets.kind.PURCHASE_COSTS}} | {{ui:auditDatasets.field.itemCode}}, {{ui:auditDatasets.field.onDate}}, and {{ui:auditDatasets.field.unitCost}}, or {{ui:auditDatasets.field.quantity}} with {{ui:auditDatasets.field.amount}} |
| {{ui:auditDatasets.kind.PRICE_LIST}} | {{ui:auditDatasets.field.itemCode}} and {{ui:auditDatasets.field.unitPrice}}, as at one day |

## Steps

1. Open the accepted request. Beside the client's file, click **{{ui:auditDatasets.importAction}}**. You can also open {{ui:audits.hub.clientData}} from the **{{ui:common.ui.viewsMenu}}** menu on the {{ui:audits.title}} page, click **{{ui:auditDatasets.importAction}}** and choose the file.
2. Under **{{ui:auditDatasets.new.fileSection}}**, check the row with the column names. If a title stands above the table, choose the row below it. A workbook with more than one sheet opens on the first one that holds a table; only the chosen sheet is imported, so import the file once for each sheet you need. If the letters of a CSV file look wrong, choose another **{{ui:auditDatasets.new.encoding}}**.
3. Under **{{ui:auditDatasets.new.whatSection}}**, choose what the file is, give it a name your team will recognize, and say which days it covers. A row dated outside those days is refused. For a file with more than one year, tick **{{ui:auditDatasets.new.leaveOut}}**.
4. Under **{{ui:auditDatasets.new.columnsSection}}**, check which column holds each field. Columns whose names say what they are are filled in for you. The first values of the column are shown under each field: check that they are what you expect.
5. Under **{{ui:auditDatasets.new.readSection}}**, answer what the file cannot say by itself: the currency, whether the amounts include VAT, and how its dates or decimals are written when that is not clear. If totals stand under the table, put the last row with data above them.
6. Look at **{{ui:auditDatasets.new.sampleSection}}**. They are shown as the import will read them. If a row says that something is wrong, correct your choices.
7. Click **{{ui:auditDatasets.new.start}}**.

The next page shows how far the import is. You can leave it: the import goes on, and the {{ui:auditDatasets.title}} list shows how it ended.

## What happens next

- An import that is {{ui:auditDatasets.status.COMPLETE}} shows its totals, its rows with their row numbers in the file, and what the file did not have. A field the file does not have reads **{{ui:auditDatasets.detail.notInFile}}**, never zero.
- Everybody who can see the audit can see the data. The client never does.
- The next file with the same column names is filled in as you left this one.

## When rows are refused

An import that is {{ui:auditDatasets.status.REFUSED}} stored nothing. Its page says what is wrong:

1. Read **{{ui:auditDatasets.detail.whatIsWrong}}** first. It groups the mistakes, and one wrong choice often explains them all.
2. If the choice was wrong, click **{{ui:auditDatasets.detail.changeAndRetry}}**. Everything you answered is still filled in. Correct it and click **{{ui:auditDatasets.new.start}}** again.
3. If the file is wrong, click **{{ui:auditDatasets.detail.download}}** to get the refused rows as a CSV file. Return or reopen the request, tell the client what to correct, and import the new file once you accept it.

A type of movement that appears only further down the file is refused the first time. After **{{ui:auditDatasets.detail.changeAndRetry}}** it is in the list of types, and you say what it does to the stock.

An import that worked may still say that something is worth knowing: an amount far from its quantity times its price, a last row that is the sum of the others, or a column name that disagrees with the currency you chose. Read these before you use the totals.

## Delete client data

- To take an attempt that did not work off the list, open it and click **{{ui:auditDatasets.detail.remove}}**. Anybody doing fieldwork can.
- To delete data that was imported, open it and click **{{ui:auditDatasets.detail.delete}}**. Only {{ui:roles.audit.OWNER}} and {{ui:roles.audit.ADMIN}} can. The rows are deleted for good and cannot be brought back; a record that they were there, and who deleted them, stays. The client's file stays too, so you can import it again.

Data of a completed audit can no longer be deleted.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:auditDatasets.importAction}}** button beside a file | The request is not accepted yet, its audit is completed or cancelled, or you do not do fieldwork on this client | Accept the request first, or ask a partner or a manager |
| {{ui:auditDatasets.problem.SAME_AS_EXISTING}} | The very same rows are in this audit already | Follow the link to them |
| {{ui:auditDatasets.problem.TABULAR_XLS_NOT_SUPPORTED}} | The file is in the older Excel format | Reopen the request and ask for it as .xlsx |
| {{ui:auditDatasets.problem.TABULAR_PASSWORD_PROTECTED}} | The file opens only with a password | Reopen the request and ask the client for a copy without one |
| {{ui:auditDatasets.refusals.codes.NUMBER_AMBIGUOUS}} | A number such as 1,234 can be one thousand or a little over one | Say what such a number is in that column and try again |
| {{ui:auditDatasets.refusals.codes.LOOKS_LIKE_A_TOTAL}} | A totals row would be counted as one more item | Put the row above it in **{{ui:auditDatasets.new.lastLine}}** and try again |
| {{ui:auditDatasets.problem.DAYS_MAY_BE_SWAPPED}} | The workbook was opened in an Excel set to another country, which can turn 3 April into 4 March | Compare a few dates with the client's documents, tick **{{ui:auditDatasets.new.daysConfirm}}** and try again |
| {{ui:auditDatasets.refusals.codes.CODE_IS_A_DATE}} | A code such as 1-5 became a date in the spreadsheet | Ask the client to correct the column and send the file again |
