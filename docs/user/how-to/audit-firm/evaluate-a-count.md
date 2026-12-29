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

The sentence above them says whether the sample is enough. If it is not, count more or do other work. A sample at random gives an estimate and no upper limit.

A minus always means that something is missing, or that the books are too high.

## Decide about each difference

The list opens on the lines with a difference, the largest first.

1. Click a line. You see the book quantity, what was counted, and everything that was recorded for it, by whom and when.
2. If you doubt the number, click **{{ui:auditInventoryCount.enter.askAgain}}**. The line goes back to those to count, and the earlier numbers stay readable.
3. Otherwise choose what the difference is. **{{ui:auditInventoryCount.results.decision.ERROR}}** leaves it in the figures. Every other answer explains it: all of it, or the part you write.
4. Say how you know: the document, the answer or the check that shows it.
5. Click **{{ui:auditInventoryCount.results.decide}}**.

The figures after decisions change at once. The figures before decisions stay beside them.

### Lines that need something else

Choose them under **{{ui:auditInventoryCount.results.show}}**.

- **Could not be counted.** Such a line is taken as if nothing were there. If a confirmation, a shipping document or a later sale shows that the goods exist, open the line and click **{{ui:auditInventoryCount.results.checkOtherwise}}**.
- **Damaged or expired goods.** They change no difference. Look at them when you judge what the goods are worth.
- **Cannot be compared.** The line was counted for another day than the day of the client's list, or the list does not have it there. If only the day was recorded wrongly, correct it under **{{ui:auditInventoryCount.tab.places}}**.

## Attach evidence

Under **{{ui:auditInventoryCount.results.evidence.title}}**, click **{{ui:auditInventoryCount.results.evidence.attach}}** and choose a file, or something that is already in Evidence. Signed sheets usually belong to the whole count. To attach a photograph to one number, open its line first.

## Conclude

1. Under **{{ui:auditInventoryCount.conclusion.title}}**, write what you found and what it means for the audit.
2. Click **{{ui:auditInventoryCount.conclusion.save}}**.

You can conclude while something is still open; the page says what. A conclusion is never changed. If something is recorded later, it reads **{{ui:auditInventoryCount.conclusion.outOfDate}}**, and you read the results again and conclude again.

## Have it reviewed

A partner or a manager who did not write the conclusion opens the same page and clicks **{{ui:auditInventoryCount.conclusion.review}}**. In a firm of one person nobody can do this. The count then stays **{{ui:auditInventoryCount.conclusion.notReviewed}}**, and that stops nothing.

## Keep it for the file

Click **{{ui:auditInventoryCount.results.excel}}**. The file has the figures, every line, every number, every decision and every draw from the list. You can download it after the audit is completed too.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:auditInventoryCount.results.noProjection.LINES_TO_COUNT}} | There are no figures yet | Click **{{ui:auditInventoryCount.results.showThem}}** and count them, or say why they could not be counted |
| {{ui:auditInventoryCount.results.outOfDate}} | The line was counted again after the decision | Open the line and decide about the new difference |
| {{ui:auditInventoryCount.refused.RESULTS_CHANGED}} | A colleague recorded something while you wrote. Your text is still there | Read the figures again and save |
| {{ui:auditInventoryCount.refused.OWN_CONCLUSION}} | Nobody reviews their own work | Ask another partner or manager |
