---
route: /t/[tenantSlug]/audits/inventory/comparison/new
---

# {{ui:auditInventoryComparison.form.title}}

This form decides which count is brought to which day, and through which of the client's movements.

## Where to find it

On [{{ui:auditInventoryComparison.title}}](comparisons.md), click **{{ui:auditInventoryComparison.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditInventoryComparison.form.whatSection}}.** The test count and the stock list. The list the count was drawn from is proposed. With another list, the comparison says nothing of the whole, only of the lines counted. Below them the page says on which day the count was made and which day the list is of.

**{{ui:auditInventoryComparison.form.movementsSection}}.** The files of the client's movements that cover the days between the count and the list. Together they have to cover every day once. A line counted on the list's day needs none.

Tick under **{{ui:auditInventoryComparison.form.leftOut}}** the movement types that only record the count's own differences in the books. Ask the client what each type means. Nothing is left out unless you tick it, and what you leave out is shown on the result.

Click **{{ui:auditInventoryComparison.form.make}}**. The page refuses a file that holds the opening stock as receipts on its first day, and says how to import it again.
