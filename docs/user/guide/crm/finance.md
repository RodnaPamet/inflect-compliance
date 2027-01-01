---
route: /t/[tenantSlug]/crm/finance
---

# {{ui:modules.crm.finance.title}}: the evidence chain

The {{ui:modules.crm.finance.title}} holds the accepted quotes that are on their way to an invoice. This guide covers one part of that page, **{{ui:modules.crm.finance.evidenceChain.action}}**: a list of quotes and entries whose record has something missing, with one next step for each. It does not cover handing off, issuing or reconciling in detail.

## Where to find it

1. Open the **{{ui:modules.names.CRM}}** module and its **{{ui:modules.crm.nav.home}}** page.
2. Click **{{ui:modules.crm.overview.openFinance}}**.
3. Click **{{ui:modules.crm.finance.evidenceChain.action}}** at the top of the page. It opens in a panel beside the queue.

There is no switch for it. It is there wherever your workspace has {{ui:modules.names.CRM}} in full. While {{ui:modules.names.CRM}} is read-only, for example after a trial or a payment has lapsed, nobody can open the finance queue, not even the Owner. You can still read accounts, deals and quotes.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the finance queue and the evidence chain | Owner, Admin, or anybody with a custom role that includes **{{ui:admin.roles.actions.finance_review}}** |
| Send an accepted quote to finance, or open or confirm its sales order | The owner of the deal, or a sales manager |

An API key cannot open it. Other people do not see the button, and the page tells them it is for finance reviewers.

## Who sees what a customer paid

In CRM, how much of an invoice is paid, and how much is still owed, is shown to finance reviewers only. If your workspace also keeps its books in ERP, everybody who can open those books sees there what customers owe. The built-in Editor and Reader roles can open them.

Everybody else who can see the deal sees whether the invoice is **{{ui:modules.crm.finance.standing.payment.PAID}}**, **{{ui:modules.crm.finance.standing.payment.PARTIAL}}** or **{{ui:modules.crm.finance.standing.payment.UNPAID}}**, and when that was read. They see it on the quote's page, under **{{ui:modules.crm.quotes.finance.title}}**, and in **{{ui:modules.crm.reports.metric.outstanding_invoices.title}}** in the sales report, where invoices are counted by state. The screen says **{{ui:modules.crm.common.financeSeesAmounts}}** where an amount would be. The total of the quote itself is still shown, because it is the seller's own figure.

If a seller should not see what customers owe in ERP either, give them a [custom role](../admin/roles.md) that leaves out everything under **{{ui:admin.resourceLabels.erp_accounting}}**. Do the same for **{{ui:admin.resourceLabels.erp_inventory}}** if they have no work in ERP at all.

## What it is for

After a customer accepts a quote, several things should follow: finance receives it, an invoice is issued, its number is attached, and somebody records whether it was delivered or paid. The evidence chain finds where that stopped.

A row on this list means that **something in the record is missing, undecided or no longer agrees**. It does not mean that somebody made a mistake, that the invoice is wrong, or that the customer has not paid.

## What you see

**When it was read.** The first line gives the time of the reading, in UTC. If the list could not be read again, a notice says so and the earlier reading stays on screen. Check the time before you rely on it.

**A summary.** How many entries were checked, how many accepted quotes have not reached finance, and how many gaps were found.

**The gaps, in groups.** Each group has a heading, and a number beside it says how many rows it holds.

| Group | Listed when | What to do next |
| --- | --- | --- |
| **{{ui:modules.crm.finance.evidenceChain.code.ATTEMPT_UNRESOLVED.title}}** | At once. The invoice was sent to the accounting book, and it is not known whether the book created it | Look in the accounting book, then use **{{ui:modules.crm.finance.reconcile.action}}** in the entry. Until you do, nothing else can issue or attach an invoice for the entry |
| **{{ui:modules.crm.finance.evidenceChain.code.ERP_ALSO_ISSUED.title}}** | At once. ERP issued an invoice for the entry while the entry could not take it. The row names the invoice | Open the entry and settle it, as described below. Until you do, no other invoice can be issued for the entry |
| **{{ui:modules.crm.finance.evidenceChain.code.IN_REVIEW_OPEN.title}}** | At once. An invoice number waits for a decision, for example because another number is already attached, or the same number is on another entry | Open the entry, click **{{ui:modules.crm.finance.review.action}}** and say which number is right |
| **{{ui:modules.crm.finance.evidenceChain.code.HANDED_OFF_NO_LINK.title}}** | 14 days after the entry was handed off to your invoicing system | Click **{{ui:modules.crm.finance.attach.action}}** in the entry. If there is no invoice yet, issue it in your invoicing system first |
| **{{ui:modules.crm.finance.evidenceChain.code.ISSUING_NO_INVOICE.title}}** | 14 days after an attempt that made no invoice, when nobody has tried again | Click **{{ui:modules.crm.finance.issue.action}}** in the entry. If the entry is also listed under **{{ui:modules.crm.finance.evidenceChain.code.REVISION_NOT_RECONCILED.title}}**, look at that first: it cannot be issued until they agree |
| **{{ui:modules.crm.finance.evidenceChain.code.ACCEPTED_NOT_OFFERED.title}}** | 14 days after the acceptance was recorded, when finance has not received the quote | The row says which: send the quote to finance, open or confirm its sales order, or open a quote whose content no longer checks out |
| **{{ui:modules.crm.finance.evidenceChain.code.LINKED_NO_RECORD.title}}** | 7 days after the invoice number was attached, with no balance and no delivery, void or dispute recorded | Click **{{ui:modules.crm.finance.balance.recordAction}}** or **{{ui:modules.crm.finance.fact.recordAction}}** in the entry |
| **{{ui:modules.crm.finance.evidenceChain.code.REVISION_NOT_RECONCILED.title}}** | At once, while the entry is under way. The entry, the accepted quote and the stored PDFs no longer agree | Open the entry and look at **{{ui:modules.crm.finance.reconciliation.title}}** to see what differs |

The 14 days for an accepted quote run from the day somebody **recorded** the acceptance, which can be later than the day the customer gave it.

**Each row.** The quote and its revision, its status, how long it has waited and since when, the customer, how the invoice is issued, the last thing confirmed about it, and what to do next. The last group shows the time of the reading instead of a wait, because it is a comparison made at that moment. One entry can appear in more than one group.

**What is not listed.** The panel says this too:

- quotes on lost deals
- quotes whose only sales order was cancelled
- quotes at private accounts
- entries still waiting in the finance queue, or held there, unless ERP also issued an invoice for one

So an empty list does not say that the queue is empty.

## What you can do

- Click **{{ui:modules.crm.finance.evidenceChain.openEntry}}** on a row to open that entry in the finance queue. The panel closes.
- Click **{{ui:modules.crm.finance.evidenceChain.openQuote}}** on an accepted quote to go to its page.

Nothing in the panel changes a record, sends a message or issues an invoice. You act in the entry or on the quote's page.

## When ERP also issued an invoice

This can happen in a workspace that has both {{ui:modules.names.CRM}} and ERP. ERP issues an invoice for an entry while the entry is being issued through an accounting connection, waits for a decision, or has another amount. The customer could then get two invoices.

The entry shows **{{ui:modules.crm.finance.evidenceChain.code.ERP_ALSO_ISSUED.title}}**, with the invoice's number and day. Finance reviewers see its amount too. While the notice is there, nobody can issue the invoice through the connection, release the entry from hold or attach a number. You can still reconcile an attempt whose outcome is not known, and decide a number that waits for review.

There are two ways to end it:

- **The ERP invoice should not exist.** Void it in ERP. The notice settles by itself, and there is nothing to choose in CRM.
- **You decide which invoice stands.** Click **{{ui:modules.crm.finance.erpInvoice.action}}** on the notice and choose:

| Choice | What it does |
| --- | --- |
| **{{ui:modules.crm.finance.erpInvoice.option.ERP_INVOICE_STANDS}}** | ERP's invoice becomes the entry's invoice. If the entry was already handed off or has a number, it first waits for a decision |
| **{{ui:modules.crm.finance.erpInvoice.option.LINKED_INVOICE_STANDS}}** | The entry keeps the invoice it has. CRM does not void ERP's invoice, so somebody has to do that in ERP |
| **{{ui:modules.crm.finance.erpInvoice.option.OTHER}}** | Removes the block and nothing else. You have to write why. Another invoice can then be issued, so check first that the customer will not get two |

You see only the choices that are possible now. ERP's invoice cannot stand while its amount is different, while an attempt's outcome is unknown, when the accounting book already issued the entry's invoice, or while {{ui:modules.names.CRM}} is held after a restore.

If ERP voids its invoice while the number waits for a decision, the entry says so. You can then only dismiss that number.

ERP invoices from before this notice existed have none, and ERP does not report them again. So nothing on this page names them. The audit log has them, as **{{ui:auditCodes.action.CRM_INVOICE_ERP_ISSUED_NOT_APPLIED}}**.

## What happens next

A row leaves the list when the missing record is there, for example when you attach the invoice's number. The list is read again after you change an entry, and when you open the panel or come back to it. If the only record of an invoice is later taken back, the invoice can return to the list.

## Empty and error states

| What you see | What it means |
| --- | --- |
| **{{ui:modules.crm.finance.forbidden}}** | You do not hold the finance review permission, or {{ui:modules.names.CRM}} is read-only in this workspace. Ask an Owner which it is. If it is read-only, the queue opens again when the workspace has {{ui:modules.names.CRM}} in full |
| **{{ui:modules.crm.finance.evidenceChain.noGapsTitle}}** | Everything that belongs on this list was checked, and nothing is missing from it. The quotes and entries named above were not checked |
| **{{ui:modules.crm.finance.evidenceChain.notAssessedTitle}}** | No entry has been handed off or issued, and no listed quote is missing from finance. This is not a finding that the record is complete |
| **{{ui:modules.crm.finance.evidenceChain.partialTitle}}** | There were more than 200 entries under way to compare, or more than 200 accepted quotes waiting. Only the oldest 200 of those were looked at. The gaps you see are real, but there may be more |
| **{{ui:modules.crm.finance.evidenceChain.partialNoGaps}}** | The same limit was met, and what was looked at has no gap. It does not mean there is none |
| **{{ui:modules.crm.finance.evidenceChain.incompleteTitle}}** | A reading stopped at its limit, so no row is listed at all. The panel names which one. It is not a finding about any entry. The list comes back when there is less outstanding work to read |
| **{{ui:modules.crm.finance.evidenceChain.loadFailed}}** | The list could not be loaded, and there is no earlier reading to show |
