---
route: /t/[tenantSlug]/erp/receivables
---

# {{ui:modules.erp.receivables.title}}

What customers owe, how late it is, and the reminders about it.

## Where to find it

In {{ui:modules.names.ERP}}, choose **{{ui:modules.erp.nav.receivables}}** in the side menu.

## What you see

The totals show what is owed by how late it is, in each currency. The list below holds the overdue documents, oldest first.

Open a document to see:

- **{{ui:modules.erp.receivables.interest.title}}**: the amount, the rate and the days of each half-year, and EUR 40 for the cost of collecting
- **{{ui:modules.erp.receivables.dispute.title}}**: record that the customer does not agree, and later how it ended
- **{{ui:modules.erp.receivables.reminders.title}}**: what was sent, when, and who read it first

{{ui:modules.names.ERP}} only works the interest out. It does not book it or invoice it. There is no figure for a document in another currency, for a private customer, or while a rate is missing. No accountant has checked the calculation.

## Send reminders

1. Choose **{{ui:modules.erp.receivables.review.action}}**.
2. Read each text and tick the ones that may go.
3. Send them.

Each document is reminded about once at each stage: from three days before its due date, once it is overdue, and once it is 30 days late. There is no reminder while a dispute is open. If something changed after you read a text, it does not go and you read the new one.

E-mail to customers is off for now. A reminder goes to a test box inside Inflect.

## Keep the interest rate up to date

The interest is the main rate of the European Central Bank plus 8 points, read on 1 January and 1 July. Inflect comes with the rates up to the first half of 2027. For a later half-year, open **{{ui:modules.erp.receivables.rates.title}}** and record the rate with the address of the page where you read it.
