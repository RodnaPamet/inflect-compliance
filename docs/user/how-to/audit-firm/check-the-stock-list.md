# Check the client's stock list

Once the client's stock list is imported into the audit, the {{ui:auditInventory.title}} page shows its items. Before you work with them, check two things: that the list agrees with the accounts, and that you have the data for the rest of the inventory work.

## Before you start

- The client's stock list is imported into the audit. See [Import the client's data](import-client-data.md).
- Have the client's trial balance for the same day as the stock list.
- To record the balance you need to do fieldwork on this client, and the audit must be planned or in progress.

## Compare the list with the accounts

1. Open **{{ui:nav.inventory}}** in the sidebar. Check that the right {{ui:auditDatasets.list.audit}} is chosen and, if there is more than one, the right {{ui:auditInventory.list}}.
2. Click **{{ui:auditInventory.ledger.record}}**.
3. If the client gave one list for each warehouse, tick every list that belongs to this balance. Only lists of the same day and the same currency are offered.
4. Under **{{ui:auditInventory.ledger.accounts}}**, write the accounts whose balances you added, for example 302, 303, 304.
5. Write the balance in the currency of the list. Under the field you see how it was read and the difference it makes. If the trial balance is in the other currency, leva or euro, convert it at 1.95583 and say so in the last field.
6. Under **{{ui:auditInventory.ledger.readFrom}}**, write which trial balance it is from.
7. If the two differ and you know why, write it under **{{ui:auditInventory.ledger.note}}**.
8. Click **{{ui:auditInventory.ledger.save}}**.

The page now shows the list, the accounts and the difference side by side. A difference does not stop your work. It stays on the page for everyone in the firm who sees the audit.

If you made a mistake, or the client sends a corrected trial balance, open **{{ui:auditInventory.ledger.details}}** under the figures, click **{{ui:auditInventory.ledger.correct}}** and record it again. The earlier record is never changed or deleted: you see it in the same place, with who recorded it and when.

## Look for what does not add up

Choose **{{ui:auditInventory.filters.look}}** in the filters:

| Choice | What it finds |
| --- | --- |
| {{ui:auditInventory.look.COST_MISSING}} | Items the list gives no cost for, or not on every row. The total of the list is too low by them |
| {{ui:auditInventory.look.ZERO_QUANTITY}} | Items with nothing in stock |
| {{ui:auditInventory.look.BELOW_ZERO}} | Items with a quantity or a value below zero. Often goods were issued before their receipt was entered |
| {{ui:auditInventory.look.SEVERAL_UNITS}} | Items in pieces on one row and in boxes on another. Their quantities cannot be added |

Click an item to see its rows, with their row numbers in the client's file, and what the audit's other data says about it.

## Ask for what is missing

Open the line that says what the data is enough for. Under each piece of work it says whether the data is enough, and what cannot be done without the rest. Click the link under the reason. A new evidence request opens with its title and description filled in. Change them as you need, choose who to ask, and send it as usual. See [Send evidence requests](send-evidence-requests.md).

## When the rows of the list were removed

A partner or a manager can remove the rows of a completed audit to make room. The items and their totals stay on this page. If the audit is opened again and you need the rows, the page says what to do:

- **{{ui:auditInventory.removed.import}}** appears while the client's file is still stored. The list is imported beside the old one, and the balance you recorded counts for it too.
- **{{ui:auditInventory.removed.ask}}** appears when the file is no longer stored. It starts a request to the client for the same file.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:auditInventory.empty.addingUpTitle}} | The list was imported a moment ago | Wait a few minutes. The items appear by themselves |
| {{ui:auditInventory.empty.failedTitle}} | Every try failed, and nothing tries again by itself | Open the list from this page. A partner or a manager can click **{{ui:auditDatasets.detail.summaryAgain}}** there |
| {{ui:auditInventory.ledger.withoutTotal}} | The client's file has no costs | Ask the client for a list with costs |
| {{ui:auditInventory.refused.SEARCH_TOO_SLOW}} | The list is very long and the search looked through all of it | Do what the message says |
| An item you know is there is not found | Its code is written differently, for example with a Latin letter in place of a Cyrillic one, or only the codes were searched | Search the beginning of the code as the client writes it, or click **{{ui:auditInventory.search.names}}** |
