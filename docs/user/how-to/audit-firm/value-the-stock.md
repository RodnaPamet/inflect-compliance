# Value a client's stock

You compare what every item of the client's stock is carried at with what it can be sold for, decide what each difference is, and conclude. The page works out the figures. The conclusion is yours.

This is for goods and finished products. Materials for production are not judged by their own selling price and need another test.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The client's stock list is imported, with costs. See [Bring in the client's data](import-client-data.md).
- A price list, or the sales around the end of the year, is imported too. Sales are the stronger evidence: they show what was paid, not what was asked. The best are sales from after the day of the stock list, because they show that those goods were sold. To compare with the last purchase, import the purchase costs.
- The codes are written the same way in both files. `00123` and `123` are two codes.

## Make the valuation

1. Open **{{ui:nav.inventory}}** in the sidebar, click **{{ui:auditInventoryValuation.all}}**, and then **{{ui:auditInventoryValuation.newAction}}**.
2. Check the audit and the stock list. If some goods have other costs of selling or another VAT rate, choose their product groups and value the others apart.
3. Under **{{ui:auditInventoryValuation.form.from}}**, choose **{{ui:auditInventoryValuation.form.PRICE_LIST}}** or **{{ui:auditInventoryValuation.form.SALES}}**. If you have both, make two valuations.
4. Write the costs of selling as a percent of the price without VAT and after the discount. Ask the client for commissions, delivery and packing. Write 0 only if there are none.
5. Under **{{ui:auditInventoryValuation.form.purchaseSection}}**, choose whether to compare with the last purchase. Read the heading of the cost column and say whether the costs include VAT.
6. Look at what is marked as proposed, and change what does not fit this client.
7. Click **{{ui:auditInventoryValuation.form.submit}}**.

## Read the result

1. Begin with **{{ui:auditInventoryValuation.result.tested}}** and **{{ui:auditInventoryValuation.result.sold}}**. If only a small part was tested or sold, the rest of the result speaks of a small part too.
2. Then read **{{ui:auditInventoryValuation.result.above}}**. It adds up every item that is carried above what it can be sold for. An item with a good price never makes up for one with a bad price.
3. If you compared with the last purchase, read **{{ui:auditInventoryValuation.result.aboveCost}}** as a question, not as an error. Transport, customs and earlier purchases at other prices are part of the cost too.
4. Read **{{ui:auditInventoryValuation.result.notTested}}**. Look at those items yourself: an item without a price is often one that nobody buys.
5. Look at the notes. **{{ui:auditInventoryValuation.sign.FEW_SOLD}}** means that the price rests on few pieces. **{{ui:auditInventoryValuation.sign.DAMAGED_AT_COUNT}}** means that the price of good pieces may not apply.
6. Goods that somebody has already bought by a signed contract are judged at the price in the contract. Ask the client for such contracts and look at those items yourself.

## Decide about each difference

1. Click an item. Read how the figure was worked out, and compare the first line with the client's file.
2. Choose what the difference is. **{{ui:auditInventoryValuation.decision.ERROR}}** leaves it as a difference that nothing explains. Every other answer explains it: all of it, or the part you write. For a difference against the last purchase, **{{ui:auditInventoryValuation.decision.OTHER_COSTS}}** is often the answer.
3. Say how you know: the document, the answer or the check that shows it.
4. Click **{{ui:auditInventoryCount.results.decide}}**.

If a colleague decided about the item while you wrote, you see their decision first and nothing of yours is lost.

## Conclude and have it reviewed

1. Under **{{ui:auditInventoryCount.conclusion.title}}**, write what you found and what it means for the audit, also for the items that were not tested.
2. Click **{{ui:auditInventoryCount.conclusion.save}}**. You can conclude while something is still open; the page says what.
3. A partner or a manager who did not write the conclusion opens the same page and clicks **{{ui:auditInventoryCount.conclusion.review}}**.

A conclusion is never changed. If something is recorded after it, the page says what, and you give a new one.

## Keep it for the file

Click **{{ui:auditInventoryValuation.result.excel}}**. The file has the choices, the figures, every listed item with its numbers in full, every decision and every conclusion and review. You can download it after the audit is completed too.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:auditInventoryValuation.refused.NO_ITEM_IN_COMMON}} | The two files write the codes in different ways | Ask the client for a file with the same codes, and import it again |
| {{ui:auditInventoryValuation.refused.CURRENCY_UNKNOWN}} | Nobody said the currency when the file was imported | Import the file again and choose the currency |
| {{ui:auditInventoryValuation.waiting.gaveUp}} | The program was busy for four minutes | Your answers are still there. Try again later |
| {{ui:auditInventoryValuation.why.ITEM_HAS_SEVERAL_UNITS}} | The rows of the item cannot be added | Look at the item yourself |
| {{ui:auditInventoryValuation.refused.OWN_CONCLUSION}} | Nobody reviews their own work | Ask another partner or manager |
