---
route: /t/[tenantSlug]/erp/bills/[billId]
---

# VAT you cannot claim on a bill

Sometimes a VAT return takes only part of the VAT on a bill, or none of it. The rest is part of what the purchase cost you, so it belongs to the cost and not to the VAT account.

## When you see it

A bill is usually put in the ledger with all its VAT on the account for VAT on purchases. Once you decide on the VAT page how much may be claimed, the bill's page says how much is left.

If only part may be claimed, the amount is known after the year's share of partial credit is recorded.

## Add it to the cost

1. Open the bill and choose **{{ui:modules.erp.bills.moveTax.action}}**.
2. Check the amount and the day. ERP works both out, and you cannot change them.
3. Check the cost account. It is the bill's own unless you choose another one.
4. Choose **{{ui:modules.erp.bills.moveTax.confirm}}**.

The entry has the day of the bill's own entry while that month is open. If the month is closed, it goes to the first day of the next open month.

Nothing is added by itself, and no VAT return changes.

## Goods in stock and fixed assets

The entry does not change the value of goods already counted in stock, or of an asset already in the register. Ask your accountant which account to use for those.

If the bill is for an asset that is not in the register yet, add the VAT to the cost first. The asset can then be registered with its full cost.

## Closing the month and the year

- From January to November the month close names the bills and the amount, and does not wait.
- December waits until every bill of the year is put right, because the yearly statements have to show the true cost. It waits too when the company left the VAT register earlier in the year.
- A bill you leave out of every return is not named, because ERP cannot know what may be claimed of it. Treat it as a bill with no credit if its VAT belongs to the cost.

## If you change your mind

Reverse the entry as you would any other, in the first month that is open from the entry's own on. That way no month is closed with a cost you know is wrong. You can then decide the VAT again and add the right amount. The bill's own entry cannot be reversed while its VAT stands in the cost.

If a fixed asset already carries the VAT, the entry stays. The month close says so and does not wait. Ask your accountant which entry is needed.

ERP follows the text of the law here, and no accountant has checked it yet. Ask yours before you rely on it. Two things are not covered: the yearly correction of partial credit, and goods that are already sold.
