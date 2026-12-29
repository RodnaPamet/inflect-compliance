# Count a client's stock

You count a part of the client's goods yourself, on your phone in the store, and keep the record for the audit. This guide takes you from the sample to the memo.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The client's stock list is imported into the audit and agrees with the accounts. See [Check the client's stock list](check-the-stock-list.md). If the client gives the list later, you can count without one.
- Decide the tolerable misstatement for the inventory.

## Draw the sample

1. Open **{{ui:nav.inventory}}** in the sidebar and click **{{ui:auditInventory.testCounts}}**.
2. Click **{{ui:auditInventoryCount.newAction}}**.
3. Give the count a name. If you visit only some of the places, choose them.
4. Under **{{ui:auditInventoryCount.form.method}}**, leave **{{ui:auditInventoryCount.method.VALUE}}**, write the tolerable misstatement and choose how sure you want to be. The page says how many lines that gives at most.
5. Set the day of the count, and whether the numbers stand for the start or the end of that day.
6. Click **{{ui:auditInventoryCount.form.draw}}**.

The sample is drawn once. Open **{{ui:auditInventoryCount.tab.draw}}** to see what it can show. If you see a mistake, click **{{ui:auditInventoryCount.aside.action}}**, say why, and draw again. Every draw from the same list stays visible.

### What the sample shows and does not show

If you find no error, you can say at the certainty you chose that the books are not too high by more than the amount on that page. The sample says nothing about items that were left out, or about places you did not choose. It says little about goods that are written too low or not at all: for those, add things you find in the store, as described below.

A sample by value cuts the list, in the order of the file, into steps of equal value and draws at a new random place in each step. So the order of the list does no harm. An item that lies across two steps can be drawn twice, once by each: you count it once, and it stands for both. So there can be fewer lines than you asked for. An older count, drawn with one start for all its steps, is different: open **{{ui:auditInventoryCount.tab.draw}}** and check there whether its list repeats in a fixed order.

## Before you go to the store

- Open the count on your phone once, while you have a connection, and click **{{ui:auditInventoryCount.enter.action}}**. Keep that page open.
- If you want paper, click **{{ui:auditInventoryCount.print.all}}**. Each place has its own sheet, without the client's quantities, and the questions of the memo after it.

## Count

1. Check the day at the top of the page.
2. Find the card. Type a part of the code or the name, or read the barcode.
3. Write what you counted and click **{{ui:auditInventoryCount.enter.save}}**. A sum is fine: `3*12+4`.
4. If a part of it is not the client's, or is damaged, or came in or went out on the day of the count, click **{{ui:auditInventoryCount.enter.more}}** and say so.
5. If you cannot count it, click **{{ui:auditInventoryCount.enter.more}}**, choose **{{ui:auditInventoryCount.enter.kind.NOT_COUNTED}}** and say why. Do not leave it empty.
6. Take a few things from the shelves that are on no card and add them with **{{ui:auditInventoryCount.found.add}}**. This is how you find goods that the client's list does not have.

You can count without a connection. The bar at the bottom says how many numbers wait on the phone, and they go by themselves later. A figure you typed and did not save stays on the phone too, but it is not sent. Before you sign out or give the phone to somebody else, check that none waits.

If a colleague counted the same line, the page asks whether yours is another place or the same goods. Another place is added. The same goods begin a new count of the line.

## Type the numbers from paper

Open the count and click **{{ui:auditInventoryCount.enter.paper}}**. Set the day that is written on the sheet, then type the numbers. Each is marked as typed from paper. Keep the signed sheet.

## Write the memo

1. On the page of the count, open **{{ui:auditInventoryCount.tab.places}}**.
2. For each place, write the last receipt and issue documents, who counted and who was there for the client.
3. Answer the questions. An answer you do not know stays **{{ui:auditInventoryCount.memo.none}}**.
4. If a place was counted on another day than the one you recorded, tick **{{ui:auditInventoryCount.place.otherDay}}** and correct it there.

## What comes next

Back at the desk, compare your numbers with the client's list and conclude. See [Evaluate a count](evaluate-a-count.md).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:auditInventoryCount.enter.notAccepted}} | The number was not saved, and the card says why | Answer what the card asks. Nothing is lost meanwhile |
| The bar says that the browser keeps nothing on the device | The window is private, or the phone's storage is full | Do not close the page until the numbers are saved |
| The bar says that your sign-in ran out | You were signed out while you counted | Sign in again on the same phone |
| {{ui:auditInventoryCount.refused.LIST_SMALLER_THAN_INTERVAL}} | The list, or the places you chose, is worth very little beside the misstatement you wrote | Choose the number of lines and say why |
| {{ui:auditInventoryCount.refused.DRAW_BUSY}} | Only a few draws are made at the same time | Wait a few minutes and click again |
