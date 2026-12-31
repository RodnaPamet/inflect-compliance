---
route: /t/[tenantSlug]/audits/inventory/counts/new
---

# {{ui:auditInventoryCount.form.title}}

This form decides what is counted. It draws a sample from the client's stock list, or begins a count without a list.

## Where to find it

On [{{ui:auditInventoryCount.title}}](test-counts.md), click **{{ui:auditInventoryCount.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditInventoryCount.form.whatSection}}.** Choose **{{ui:auditInventoryCount.form.fromList}}** or **{{ui:auditInventoryCount.form.withoutList}}**, and give the count a name. If the client's list says where the goods are, you can choose only the places you visit.

**{{ui:auditInventoryCount.form.drawSection}}.** Only for a stock list.

| Choice | What it means |
| --- | --- |
| {{ui:auditInventoryCount.method.VALUE}} | As a rule an item worth more is likelier to be drawn, and the largest are always taken |
| {{ui:auditInventoryCount.method.RANDOM}} | Every item has the same chance. No limit of error is worked out from it. It is the only way when the list has no values |

For a sample by value, write the tolerable misstatement and choose how sure you want to be. Under the answers you see how many lines that gives at most, from what can be drawn: items with one unit, a quantity and a value above zero. If you choose the number yourself, say why. There can be fewer lines than you ask for: an item can be drawn twice, and it is then one line that stands for both. The page warns you when that number may not be enough for the misstatement you wrote.

If lines were already drawn from the same list in this audit, the earlier draws are named and you say why you draw again.

**{{ui:auditInventoryCount.form.daySection}}.** The day is proposed for each number and can be changed while you count. Say whether the numbers stand for the start or the end of that day.

## What the sample shows and does not show

- It lets you say, at the certainty you chose, that the books are not too high by more than an amount. The count's page shows that amount after the draw, for the case that you find no error.
- It speaks only of what it was drawn from. It says nothing about items that were left out, or about places you did not choose.
- It says little about goods that are written too low or not at all. For those, count things you find in the store and look for them in the list.

## What you can do

Click **{{ui:auditInventoryCount.form.draw}}**. The sample is drawn once and is never changed. If something was wrong, set the count aside and make another; both stay visible.
