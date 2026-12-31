---
route: /t/[tenantSlug]/audits/inventory/counts/[countId]
---

# One test count

This page shows one of your counts: its lines beside the client's figures, what the count found, your conclusion, what you saw in each place, and how the lines were chosen. It is for the desk. While you count, use [the page for counting](test-count-enter.md), which does not show the client's figures.

## Where to find it

Click a count on [{{ui:auditInventoryCount.title}}](test-counts.md).

## Who can use it

Everyone in the firm who can see this client's audits can read it. People who do audit fieldwork can print it and download it as Excel, also after the audit is completed. They can record in it, decide and conclude while the audit is planned or in progress and the count is not set aside. A conclusion is reviewed by a partner or a manager who did not write it.

## What you see

At the top: its state, whether there is a conclusion, how many lines have an answer, the day, the method and the stock list. A line below says how many draws exist from the same list. If numbers wait on the device you are using, that is said too.

**{{ui:auditInventoryCount.tab.lines}}.** Each item with its place, the quantity and value in the client's list, why it is in the count, and whether it has an answer.

**{{ui:auditInventoryCount.tab.results}}.** What the count found, in these parts:

- **{{ui:auditInventoryCount.results.sample}}.** The {{ui:auditInventoryCount.results.figure.total}} is what the errors you found say about everything the lines were drawn from. The {{ui:auditInventoryCount.results.figure.limit}} is how much too high the books could be at the certainty you chose. Beside them is the tolerable misstatement you wrote, and one sentence says how the three stand to each other and what the sample is about, with what was left out of the draw. How the figures are made up, before and after your decisions, unfolds below them. Beside them you see how many lines were checked another way, how many had another number before, and the errors in lines added by hand, which are in none of the figures. As long as a drawn line has no answer, or cannot be compared, there are no figures and the page says how many lines are missing. A minus always means that something is missing or the books are too high.
- **{{ui:auditInventoryCount.results.lines}}.** The book quantity, what was counted, the difference and your decision. The page opens on the lines with a difference, the largest first, or on those that could not be compared when none has one. Under **{{ui:auditInventoryCount.results.show}}** you can choose others: lines that could not be counted, were checked another way, have damaged goods or cannot be compared. Click a name to see everything that was recorded for the line, by whom and when.
- **{{ui:auditInventoryCount.conclusion.title}}.** The auditor's own words and the review. The program writes neither. What is still open and what the sample says is repeated here for whoever reads or reviews. Each conclusion keeps what the results said when it was given. If something is recorded afterwards, both stay and read **{{ui:auditInventoryCount.conclusion.outOfDate}}**, and the page lists what was recorded.
- **{{ui:auditInventoryCount.results.evidence.title}}.** Files that belong to the count or to one number of it. What was taken off again stays listed, with who and when.
- **{{ui:auditInventoryCount.results.otherDraws.title}}.** Shown when there are any: what each found, also those set aside. Errors found in one draw do not go away with the next.

A line counted for another day than the day of the list cannot be compared yet.

**{{ui:auditInventoryCount.tab.places}}.** For the whole count and for each place: the last receipt and issue documents, documents seen and not booked yet, who counted, who was there for the client, and eight questions about how the client's own count was made. Each save is a new record. The earlier ones stay. If a colleague saved the same place while you typed, you see their record and yours is kept.

**{{ui:auditInventoryCount.tab.draw}}.** What the sample can show if no error is found, and everything another person needs to draw the same lines from the client's file: the steps for a spreadsheet, what was left out and why, and every draw made from the same list. It also says how many lines were drawn twice, by two steps in a row: each is counted once and stands for both. For an older count, drawn with one start for all its steps, the page asks you to check whether the list repeats in a fixed order that matches the step. If the lines are too few for the misstatement you wrote, the page says so on every tab.

## What you can do

- **{{ui:auditInventoryCount.enter.action}}.** Opens the page for counting.
- **{{ui:auditInventoryCount.print.all}}.** A PDF with a sheet for each place: code, name, unit and empty boxes, and after it the questions of the memo. Every page names the client, the count and the place. It has no quantities of the client. An empty sheet is under **{{ui:auditInventoryCount.tab.places}}**.
- **{{ui:auditInventoryCount.enter.paper}}.** For the numbers of a signed sheet.
- **Decide about a difference.** On **{{ui:auditInventoryCount.tab.results}}**, click the line and say what the difference is, how much of it that explains, and how you know. What you explain is no error. If something else is recorded for the line, the decision reads **{{ui:auditInventoryCount.results.outOfDate}}** and explains nothing. It counts again only if the difference becomes the same one.
- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}.** On **{{ui:auditInventoryCount.tab.results}}**, tick the lines with a difference first. A row raised before shows where. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).
- **{{ui:auditInventoryCount.enter.askAgain}}.** On the same line. It goes back to those to count, for everybody, and the earlier numbers stay readable.
- **{{ui:auditInventoryCount.conclusion.save}}** and **{{ui:auditInventoryCount.conclusion.review}}.** Nothing has to be finished first.
- **{{ui:auditInventoryCount.results.evidence.attach}}.** A new file, or something that is already in Evidence. It belongs to the whole count, or to one number if you attach it on its line.
- **{{ui:auditInventoryCount.results.excel}}.** The count with every line, number, decision, record of a place, conclusion, piece of evidence and draw. The page shows cents; the file has every decimal.
- **{{ui:auditInventoryCount.pick.add}}.** Adds an item that was not drawn. It is kept apart from the sample.
- **{{ui:auditInventoryCount.aside.action}}.** For a count that will not be used. Say why. It stays readable, it cannot be used again, and it still counts as a draw.

See [Evaluate a count](../../how-to/audit-firm/evaluate-a-count.md) for the steps.
