# Raise a finding or ask the client from the stock work

When the stock work finds something, you can make it a finding of the audit, or ask the client about it, without typing the items again. This works from a test count, a valuation, an ageing, a comparison of counts, the item register, the difference to the accounts and a cut-off test. The items stay linked, so the same item is not raised twice.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The count, the calculation or the cut-off test was not set aside.

## Choose what to raise

1. Open the results: **{{ui:auditInventoryCount.tab.results}}** of a test count, or one valuation, ageing or comparison.
2. Tick the rows. On a count, a line can be raised when it shows a difference or could not be counted. On a calculation, a row can be raised when it is one of what the calculation found. Choose up to 50 at once.
3. Click **{{ui:auditInventoryExceptionLinks.raiseFinding}}** or **{{ui:auditInventoryExceptionLinks.askClient}}**.

Elsewhere:

- **The item register.** Tick items that show one of the looks: {{ui:auditInventory.look.COST_MISSING}}, {{ui:auditInventory.look.ZERO_QUANTITY}}, {{ui:auditInventory.look.BELOW_ZERO}} or {{ui:auditInventory.look.SEVERAL_UNITS}}.
- **The accounts.** When the list does not agree with the balance you recorded, or some of its rows have no value, the panel shows the two buttons. Only the latest balance can be raised. A new balance is a new matter.
- **A cut-off test.** Tick documents whose last check found them on the wrong side. Documents nobody booked have the two buttons above their list. A document checked again later is still the one raised.

A row that was raised before shows where, as a link. On the register an item shows it was raised also when that was from a count or a calculation. It is left out if you raise it again the same way, but you can still ask the client about an item you made a finding of.

## Raise a finding

1. Check the title. It says what was found and how many items, never which items, because it is read in the list of findings.
2. Read the description. It lists each item and what the work found of it. Add what the finding means.
3. Choose how serious it is. Nothing is chosen for you.
4. Click **{{ui:auditInventoryExceptionLinks.finding.save}}**. The finding is a draft, reviewed like any other finding of the audit.

## Ask the client

1. Check the title and the text. They name the items and ask for an explanation. They never say how the items were chosen.
2. Click **{{ui:auditInventoryExceptionLinks.request.save}}**. A draft request is made with you as its requester, and its form opens.
3. Choose whom to ask and when it is due, then send it, as with any request. See [Send evidence requests](send-evidence-requests.md).

## Find the way back

A finding or a request made this way shows **{{ui:auditInventoryExceptionLinks.back.title}}**, with a link to each count, calculation, stock list, balance or cut-off test and how many of its items it holds. If the client's file was deleted since, the list is named without a link, and the item codes stay.

If the finding is deleted or the request cancelled, the items can be raised again.
