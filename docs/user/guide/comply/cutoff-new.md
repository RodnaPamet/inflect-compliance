---
route: /t/[tenantSlug]/audits/inventory/cut-off/new
---

# {{ui:auditInventoryCutoff.form.title}}

This form decides which of the client's movements are tested, and which days around the period end.

## Where to find it

On [{{ui:auditInventoryCutoff.title}}](cutoff-tests.md), click **{{ui:auditInventoryCutoff.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditInventoryCutoff.form.whatSection}}.** The file of the client's stock movements to read. It needs document numbers: a test groups the lines of one document together.

**{{ui:auditInventoryCutoff.form.windowSection}}.** The period end, which is proposed as the day of the newest stock list, and how many days before and after it to look at. 7 days each side is proposed, and a side can be up to 31 days. When the stock was counted some days away from the period end, choose the count and the window can reach as far as its day, up to 62 days.

The page shows the days whose documents are in the test. Click **{{ui:auditInventoryCutoff.form.make}}**. What is in the window is fixed when the test is made.
