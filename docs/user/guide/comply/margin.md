---
route: /t/[tenantSlug]/audits/profitability/[runId]
---

# A margin

This page shows one margin: the whole, whether it reconciles to the sales file, its periods and groups, its trends, the exceptions it found, what you decided about each, and your conclusion.

## Where to find it

On [{{ui:auditProfitability.title}}](margins.md), click a margin.

## Who can use it

| Action | Who |
| --- | --- |
| Read it | Everyone in the firm who can see this client's audits |
| Download it as Excel or PDF | People who do audit fieldwork, also after the audit is completed |
| Decide, conclude and set it aside | People who do audit fieldwork, while the audit is planned or in progress |
| Review a conclusion | A partner or a manager who did not write it |

## What you see

**{{ui:auditProfitability.run.figures}}.** Revenue, cost, margin and margin rate, how many lines have a cost, and how many took it from purchases. A rate is not given where some lines have no cost: the sentence in its place says why.

**{{ui:auditProfitability.reconcile.title}}.** Whether every figure can be trusted to add up, check by check, each with what this margin holds and what it is held to:

| Check | What it compares |
| --- | --- |
| {{ui:auditProfitability.reconcile.check.LINES}} | Every line of the file is read once |
| {{ui:auditProfitability.reconcile.check.REVENUE}} | The lines' values as filed, before VAT comes off, with the total the import added up |
| {{ui:auditProfitability.reconcile.check.OWN_COST}} | The costs the lines give themselves, before any from purchases, with the import's total |
| {{ui:auditProfitability.reconcile.check.PERIODS}} | The periods' lines, revenue and cost add up to the whole |
| {{ui:auditProfitability.reconcile.check.GROUPS}} | The groups' lines, revenue and cost, with the other groups together, add up to the whole |

**{{ui:auditProfitability.reconcile.badge.MATCH}}** means equal to the millionth. **{{ui:auditProfitability.reconcile.badge.DIFFERS}}** means a figure is off: do not rely on the margin until you know why. **{{ui:auditProfitability.reconcile.badge.NOT_CHECKED}}** says why the file could not be held to: the margin was made before it kept what it read, it reads only some groups, or the file's record is gone.

**{{ui:auditProfitability.run.periods}}**, **{{ui:auditProfitability.run.groups}}** and **{{ui:auditProfitability.trends.title}}.** The figures of each period and group, and the margin rate by period on a chart. Open a group for its own trend and products.

**{{ui:auditProfitability.found.title}}.** How many products were found as a negative margin, a sale below cost, a thin margin or a sharp move, and by how much they fall short. Click a product to decide what its shortfall is.

**{{ui:auditProfitability.compare.title}}.** This margin beside one of an earlier audit of the same client.

**{{ui:auditInventoryCount.conclusion.title}}.** What is still open, your conclusion and its review.

## What you can do

- **{{ui:auditProfitability.result.excel}}**: a file with the choices, the reconciliation, every period, group and listed product, every exception, decision and conclusion.
- **{{ui:auditProfitability.result.pdf}}**: the report, with the same figures, written the same way.
- **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}** from the exceptions. See [Raise a finding or ask the client from the stock work](../../how-to/audit-firm/raise-a-finding-from-inventory.md).

## How the figures are worked out

See [Work out the client's margins](../../how-to/audit-firm/work-out-margins.md#how-the-figures-are-worked-out). The page, the Excel file and the PDF write every figure by the same rules.
