---
route: /t/[tenantSlug]/audits/inventory/cut-off/[testId]
---

# A cut-off test

This page shows one cut-off test: the documents of its window, the day the goods of each one moved, what that comes to as a correction of the stock, and your conclusion.

## Where to find it

On [{{ui:auditInventoryCutoff.title}}](cutoff-tests.md), click a test.

## Who can use it

| Action | Who |
| --- | --- |
| Read it | Everyone in the firm who can see this client's audits |
| Check documents, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

## What you see

**{{ui:auditInventoryCutoff.result.found}}.** How many documents were checked of those in the window, how many errors, and the correction to the stock:

| Figure | What it means |
| --- | --- |
| {{ui:auditInventoryCutoff.result.net}} | Plus: the stock at the period end was too low by this. Minus: it was too high. Each currency is shown apart |
| Gross | The errors added up without their signs |

An error of no known value is counted beside the figures, never as a zero.

**{{ui:auditInventoryCutoff.last.title}}.** When the test names a count, the last receipt and the last issue noted there, and whether the file booked them, on which day.

**{{ui:auditInventoryCutoff.missing.title}}.** Gaps in the client's own numbering of a way. They are a question to ask, not an error: suppliers number their own documents.

**{{ui:auditInventoryCutoff.documents.title}}.** The documents nearest the period end first. Click one to check it.

**{{ui:auditInventoryCutoff.notBooked.title}}.** The documents you found on paper that no line of the file holds.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review.

## Check a document

1. Click the document. The page shows its lines and value as the file booked them.
2. Type the day the goods moved, received or shipped as the paper shows. Or tick **{{ui:auditInventoryCutoff.check.notProduced}}**.
3. When one number covers several documents, tick **{{ui:auditInventoryCutoff.check.several}}** and type only the part on the wrong side.
4. Say in the note what you saw, for example the delivery terms.

A second check of a document corrects the first. Every check stays on record.

To make documents found on the wrong side a finding, or ask the client about them, tick them and click **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}**. Documents nobody booked have the same two buttons. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).

## Add a document from the paper

Click **{{ui:auditInventoryCutoff.paper.action}}** and type its number and its way. The page looks for it in the file. One that is there is checked where it was booked. One that is not is added as not booked, with what it is worth.

## What the result does not say

The program takes the client's movements as they are recorded and the days you type. Whether the documents are true, and what the errors mean for the audit, is your judgement: it concludes nothing.
