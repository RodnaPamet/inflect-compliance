---
route: /t/[tenantSlug]/audits/profitability/new
---

# {{ui:auditProfitability.form.title}}

This form decides which sales a margin reads, in which periods, where a line's cost comes from when it has none, and what counts as an exception.

## Where to find it

On [{{ui:auditProfitability.title}}](margins.md), click **{{ui:auditProfitability.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditProfitability.form.sales}}.** The client's sales imported in this audit and, if they have product groups, which of them. A margin of some groups only is not held to the whole file.

**{{ui:auditProfitability.form.period}}.** Months, quarters or years.

**{{ui:auditProfitability.form.vatRate}}.** Asked only when the sales include VAT. It is taken out of every line before anything is added up.

**{{ui:auditProfitability.form.purchases}}.** Used only for the lines that give no cost of their own: the average cost of the same product's purchases in the same period, their value divided by their quantity. Without purchase costs, such a line has no cost and its product no margin. It never counts as a margin of the whole price.

**{{ui:auditProfitability.form.exceptions}}.** **{{ui:auditProfitability.form.thinPercent}}**, 5 to start with, and **{{ui:auditProfitability.form.sharpPoints}}**, 10 to start with. A negative margin and a sale below its own cost are always found.

Click **{{ui:auditProfitability.form.make}}**. A large file can take a while; the page waits for it.

See [Work out the client's margins](../../how-to/audit-firm/work-out-margins.md) for how the figures are worked out.
