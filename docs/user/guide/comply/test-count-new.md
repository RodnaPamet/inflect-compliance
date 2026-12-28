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
| {{ui:auditInventoryCount.method.VALUE}} | An item worth more is likelier to be drawn, and the largest are always taken |
| {{ui:auditInventoryCount.method.RANDOM}} | Every item has the same chance. No limit of error is worked out from it. It is the only way when the list has no values |

For a sample by value, write the tolerable misstatement and choose how sure you want to be. Under the answers you see about how many lines that gives. If you choose the number yourself, say why, and the page warns you when even a count with no errors could not rule out the misstatement you wrote.

If lines were already drawn from the same list in this audit, the earlier draws are named and you say why you draw again.

**{{ui:auditInventoryCount.form.daySection}}.** The day is proposed for each number and can be changed while you count. Say whether the numbers stand for the start or the end of that day.

## What you can do

Click **{{ui:auditInventoryCount.form.draw}}**. The sample is drawn once and is never changed. If something was wrong, set the count aside and make another; both stay visible.
