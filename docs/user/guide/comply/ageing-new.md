---
route: /t/[tenantSlug]/audits/inventory/ageing/new
---

# {{ui:auditInventoryAgeing.form.title}}

This form decides which stock list is aged, where its dates come from, and the thresholds.

## Where to find it

On [{{ui:auditInventoryAgeing.title}}](ageings.md), click **{{ui:auditInventoryAgeing.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditInventoryAgeing.form.whatSection}}.** The stock list and, if the client's file has product groups, which of them.

**{{ui:auditInventoryAgeing.form.datesSection}}.**

| Choice | What it uses |
| --- | --- |
| {{ui:auditInventoryAgeing.form.source.MOVEMENTS}} | The files of stock movements you choose. Together they have to cover every day up to the day of the list, and no day twice. Issues and receipts are told apart, so goods that only arrived do not look sold |
| {{ui:auditInventoryAgeing.form.source.LIST}} | The date of the last movement written in the list itself. It cannot say whether goods went in or out |

With movements, choose **{{ui:auditInventoryAgeing.form.basis}}**: the last issue, or the last movement of any kind. Then tick the movement types that are no purchase, use or sale, such as count adjustments, write-offs and goods returned by customers. They are left out of every date and every quantity.

**{{ui:auditInventoryAgeing.form.thresholdsSection}}.** When an item counts as slow-moving, when as not issued for long, and how many years of stock are too many. The proposed values are a starting point, not a standard. Change them where the client's goods call for it.
