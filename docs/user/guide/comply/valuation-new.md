---
route: /t/[tenantSlug]/audits/inventory/valuation/new
---

# {{ui:auditInventoryValuation.form.title}}

This form decides what the client's stock list is compared with, and what is taken off a price before it is compared.

## Where to find it

On [{{ui:auditInventoryValuation.title}}](valuations.md), click **{{ui:auditInventoryValuation.newAction}}**.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress.

## What you see

**{{ui:auditInventoryValuation.form.whatSection}}.** The stock list and, if the client's file has product groups, which of them. Value goods apart if they have other costs of selling or another VAT rate.

**{{ui:auditInventoryValuation.form.sellingSection}}.** Choose where the selling price comes from.

| Choice | What it compares with |
| --- | --- |
| {{ui:auditInventoryValuation.form.PRICE_LIST}} | The price that applied on the day of the stock list, less the usual discount. A price without a date of its own counts from the day of the price list. A lower price soon after the day is compared with instead, or only marked |
| {{ui:auditInventoryValuation.form.SALES}} | What each item was sold for on average in the days you choose. What was returned does not count as sold. An item of which very little was sold is not tested. Sales after the day of the stock list are better evidence than sales before it: they show that the goods in the list were sold |
| {{ui:auditInventoryValuation.form.NONE}} | Nothing. The result then says nothing about what the goods can be sold for |

Then write the costs of selling, and the costs of completing goods that are not finished. Both are a percent of the price without VAT and after the discount. If the prices include VAT, write the rate. What is left is the net realisable value: what the goods can be sold for, less those costs.

If somebody has already bought goods by a signed contract, judge them at the price in the contract yourself. This form knows nothing of contracts.

**{{ui:auditInventoryValuation.form.purchaseSection}}.** Choose whether to compare with the last purchase up to the day of the list. The heading of the cost column in the client's file is shown. Say whether those costs include VAT. If the heading says something else than you do, the page warns you. The amount of the purchase for its quantity is used, and the unit cost only where one of the two is missing.

**{{ui:auditInventoryValuation.form.smallestSection}}.** An item is listed when its difference is above both the amount and the percent. It must also be more than the rounding of the prices in the files can come to: if the client's costs show two decimals, up to half a cent for each piece is only rounding. Smaller differences are added up in one line, so nothing disappears.

If the stock list has a unit cost and an amount in the same row, quantity by unit cost is compared with the amount too. You do not choose this.

## What the page fills in, and what it does not

- It proposes the days of sales, the days for a lower price, the smallest part sold and the smallest difference. Each of them says that it is a proposal. Change them when they do not fit.
- It never fills in costs of selling or completing, a discount or a VAT rate, because a 0 there is a statement of yours.

## What you can do

Click **{{ui:auditInventoryValuation.form.submit}}**. A very long list takes up to three minutes. If the program is importing a file or working out something else, the page waits and tries again by itself for four minutes. What you chose stays on the page meanwhile, and after a refusal.

The result is never changed afterwards. If a choice was wrong, set the valuation aside and make another; both stay visible.
