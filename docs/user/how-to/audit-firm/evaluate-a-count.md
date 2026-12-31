# Evaluate a count

After you counted a client's stock, you compare your numbers with the client's list, decide what each difference is, and conclude. The page works out the figures. The conclusion is yours.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The count is done. See [Count a client's stock](count-the-stock.md). You can look at the results earlier, but there are no figures until every drawn line has an answer.

## Read the figures

1. Open **{{ui:nav.inventory}}** in the sidebar, click **{{ui:auditInventory.testCounts}}**, and open the count.
2. Open **{{ui:auditInventoryCount.tab.results}}**.
3. Under **{{ui:auditInventoryCount.results.sample}}**, compare three figures:
   - **{{ui:auditInventoryCount.results.figure.total}}**: what the errors you found say about everything the lines were drawn from.
   - **{{ui:auditInventoryCount.results.figure.limit}}**: how much too high the books could be, at the certainty you chose.
   - **{{ui:auditInventoryCount.results.tolerable}}**: the largest error you said the audit can live with.

A line that was drawn twice, by two steps in a row, stands for both of them in these figures. The page says how many such lines there are.

The sentence above them says whether the sample is enough for books that are too high, and what the sample is about. It says nothing about what was left out of the draw: look at that apart. A sample at random gives an estimate and no upper limit.

If the sample is not enough, make a new, larger draw, or do other work. Lines you add by hand do not change these figures. The errors you found in one draw still count after a new one: the page lists the other draws from the list with what they found. If you added lines by hand and found errors in them, add those to the projected misstatement when you conclude.

Look also at the lines that were checked another way and not counted, and at those that had another number before. The page says how many there are. Both can make a shortage go away without a decision.

A minus always means that something is missing, or that the books are too high.

## Decide about each difference

The list opens on the lines with a difference, the largest first. If no line has one, it opens on those that could not be compared.

1. Click a line. You see the book quantity, what was counted, and everything that was recorded for it, by whom and when.
2. If you doubt the number, click **{{ui:auditInventoryCount.enter.askAgain}}**. The line goes back to those to count, and the earlier numbers stay readable.
3. Otherwise choose what the difference is. **{{ui:auditInventoryCount.results.decision.ERROR}}** leaves it in the figures. Every other answer explains it: all of it, or the part you write. If the client corrects an error because you found it, it is still an error here: a drawn line stands for items that were not drawn.
4. Say how you know: the document, the answer or the check that shows it.
5. Click **{{ui:auditInventoryCount.results.decide}}**.

If a colleague decided about the line while you wrote, you see their decision first and nothing of yours is lost.

The figures after decisions change at once. The figures before decisions stay beside them.

### Lines that need something else

Choose them under **{{ui:auditInventoryCount.results.show}}**.

- **Could not be counted.** Such a line is taken as if nothing were there. If a confirmation, a shipping document or a later sale shows that the goods exist, open the line and click **{{ui:auditInventoryCount.results.checkOtherwise}}**.
- **Damaged or expired goods.** They change no difference. Look at them when you judge what the goods are worth.
- **Cannot be compared.** The line was counted for another day than the day of the client's list, or the list does not have it there. If only the day was recorded wrongly, correct it under **{{ui:auditInventoryCount.tab.places}}**. Otherwise compare the line yourself with the movements between the two days, and write it in your conclusion.

## Attach evidence

Under **{{ui:auditInventoryCount.results.evidence.title}}**, click **{{ui:auditInventoryCount.results.evidence.attach}}** and choose a file, or something that is already in Evidence. Signed sheets usually belong to the whole count. To attach a photograph to one number, open its line first. What you take off again stays listed, with who took it off and when.

## Conclude

1. Under **{{ui:auditInventoryCount.conclusion.title}}**, write what you found and what it means for the audit.
2. Click **{{ui:auditInventoryCount.conclusion.save}}**.

You can conclude while something is still open; the page says what. A conclusion is never changed. The page keeps what the results said when it was given. If something is recorded later, it reads **{{ui:auditInventoryCount.conclusion.outOfDate}}** and the page says what. Read the results again and give a new conclusion, the same one or another.

## Have it reviewed

A partner or a manager who did not write the conclusion opens the same page and clicks **{{ui:auditInventoryCount.conclusion.review}}**. In a firm of one person nobody can do this. The count then stays **{{ui:auditInventoryCount.conclusion.notReviewed}}**, and that stops nothing.

## Keep it for the file

Click **{{ui:auditInventoryCount.results.excel}}**. The file has the figures, every line, every number, every decision, the record of each place with its documents, the names and the answers of the memo, every conclusion and review, the evidence with what was taken off, and every draw from the list. You can download it after the audit is completed too.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:auditInventoryCount.results.noProjection.LINES_TO_COUNT}} | There are no figures yet | Click **{{ui:auditInventoryCount.results.showThem}}** and count them, or say why they could not be counted |
| {{ui:auditInventoryCount.results.outOfDate}} | Something was recorded for the line after the decision: a new number, a corrected day, or that it could not be counted | Open the line and decide again. The old decision counts again only if the difference becomes the same number |
| {{ui:auditInventoryCount.refused.RESULTS_CHANGED}} | A colleague recorded something while you wrote. Your text is still there | Read the figures again and save |
| {{ui:auditInventoryCount.refused.CONCLUSION_CHANGED}} | A colleague was faster. Your text is still there | Read theirs and save yours only if you see it differently |
| {{ui:auditInventoryCount.refused.OWN_CONCLUSION}} | Nobody reviews their own work | Ask another partner or manager |
