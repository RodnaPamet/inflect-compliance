---
route: /t/[tenantSlug]/audits/inventory/counts/[countId]
---

# One test count

This page shows one of your counts: its lines beside the client's figures, what you saw in each place, and how the lines were chosen. It is for the desk. While you count, use [the page for counting](test-count-enter.md), which does not show the client's figures.

## Where to find it

Click a count on [{{ui:auditInventoryCount.title}}](test-counts.md).

## Who can use it

Everyone in the firm who can see this client's audits can read it. People who do audit fieldwork can print it, also after the audit is completed. They can record in it while the audit is planned or in progress and the count is not set aside.

## What you see

At the top: its state, how many lines have an answer, the day, the method and the stock list. A line below says how many draws exist from the same list. If numbers wait on the device you are using, that is said too.

What was counted is not shown here yet. **Results come with a later update.** Every number is kept until then.

**{{ui:auditInventoryCount.tab.lines}}.** Each item with its place, the quantity and value in the client's list, why it is in the count, and whether it has an answer.

**{{ui:auditInventoryCount.tab.places}}.** For the whole count and for each place: the last receipt and issue documents, documents seen and not booked yet, who counted, who was there for the client, and eight questions about how the client's own count was made. Each save is a new record. The earlier ones stay. If a colleague saved the same place while you typed, you see their record and yours is kept.

**{{ui:auditInventoryCount.tab.draw}}.** What the sample can show if no error is found, and everything another person needs to draw the same lines from the client's file: the steps for a spreadsheet, what was left out and why, and every draw made from the same list. If the lines are too few for the misstatement you wrote, the page says so on every tab.

## What you can do

- **{{ui:auditInventoryCount.enter.action}}.** Opens the page for counting.
- **{{ui:auditInventoryCount.print.all}}.** A PDF with a sheet for each place: code, name, unit and empty boxes, and after it the questions of the memo. Every page names the client, the count and the place. It has no quantities of the client. An empty sheet is under **{{ui:auditInventoryCount.tab.places}}**.
- **{{ui:auditInventoryCount.enter.paper}}.** For the numbers of a signed sheet.
- **{{ui:auditInventoryCount.pick.add}}.** Adds an item that was not drawn. It is kept apart from the sample.
- **{{ui:auditInventoryCount.aside.action}}.** For a count that will not be used. Say why. It stays readable, it cannot be used again, and it still counts as a draw.
