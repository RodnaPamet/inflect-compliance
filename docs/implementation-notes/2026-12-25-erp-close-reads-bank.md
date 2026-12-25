# 2026-12-25 — The month close reads the bank

## Design

P18's month close compared the bank with a balance one person stated and
another approved, because the books had no bank records then. P20 brought
statements, matching and the reconciliation. This change joins them: where a
bank account has statements in ERP, the close reads the statements and nobody
states a balance for it.

```
ErpBankStatement ──▶ balance on the month's last day ─┐
ErpBankMovement ───▶ what the books had taken of it ──┼─▶ BANK line of the close
ErpPosting ────────▶ the ledger, per currency ────────┘
accounts without statements ──▶ a stated balance, as before
```

- **An account is read from the bank** from the month its first statement
  begins in. Before that, and for accounts without statements, the stated
  balance stays.
- **The bank's figure** is the closing balance of the first statement that
  reaches the month's end, less what that statement moved after it. Without
  such a statement there is no figure, and the line says which account waits
  for one. A closed bank account whose last statement ended on zero counts as
  zero.
- **What holds the month**: a missing statement, two statements that do not
  follow each other, a line nobody has decided, a transaction not in the books
  by the month's last day, and an entry in another currency than the account's.
- **A match or an undo that waits for approval** and would post into the month
  is on the line for unposted documents.
- **A month the bank moved money in closes only through its close.** The
  service refuses the one-step close, and the database refuses it for any
  other writer (`erp_fiscal_period_bank_guard`).

## Files

| File | Role |
| --- | --- |
| `usecases/erp/bank-in-books.ts` | what the books hold of each transaction on a day; the reconciliation and the close share it |
| `usecases/erp/close/sources/bank.ts` | the BANK line's reader |
| `usecases/erp/close/sources/external.ts` | stated balances, without the accounts read elsewhere |
| `usecases/erp/close/sources/unposted.ts` | matches and undos that wait for approval |
| `usecases/erp/close/imports.ts` | refuses a balance stated for an account the bank answers for |
| `usecases/erp/books.ts` | asks both questions before a one-step close |
| `prisma/migrations/20261225140000_erp_close_reads_bank/` | `erp_period_holds_bank_items` and its trigger |
| `lib/erp/close/close-ui.ts`, `erp/close/[runId]/` | the words, the links to the bank, and the accounts left out of the balance form |

## Decisions

- **One SQL text for "in the books".** The reconciliation and the close would
  otherwise come to disagree about the same transaction.
- **A trigger of its own, not a wider `erp_period_needs_close_run`.** P23 also
  replaces that function. Two migrations that each carry a full copy lose one
  of the two changes, whichever lands second.
- **Two statements follow each other by their balances**, as P20 decided. Days
  without a statement between two equal balances are not a gap.
- **A close names ledger accounts, never bank accounts.** Seeing the bank takes
  a permission of its own (`erp.bank_view`), and a close is read without it.
- **The month of the opening balances is the first one read.** What the bank
  moved before that day is inside the opening balances already.
- **A lev account says nothing about a month kept in euro.** The banks turned
  those accounts into euro on 1 January 2026.
- **A balance stated before the first statement arrived is kept, and the part
  the bank now answers for no longer counts.** Deleting it would rewrite what
  two people signed.

## Risk assessment

**Class: SIGNIFICANT** (one migration: a function and a trigger, no table and
no data change).

- **A month that closed in one step may now need its close.** Only where a bank
  statement moved money in it or a match would post in it. The answer is the
  existing 409 `ERP_PERIOD_NEEDS_CLOSE_RUN`.
- **A signature on the bank line goes stale** in a close under way when the
  account has statements, because the line now reads something else. A person
  signs again. A close already locked is not read again.
- **A month held by the bank** can be cleared only in the bank screens: import
  the missing statement, decide the line, match the transaction.
- Nothing contacts a bank. Feeds stay off, and statements come from files.

## Rollback

Redeploy the previous image. The close asks for a stated balance again, and
signatures on the bank line go stale once more. The trigger stays: the previous
image then meets it as an unhandled error when it closes in one step a month
the bank moved money in. Close that month through its close, or drop the
trigger `erp_fiscal_period_bank_guard` in a forward migration. No data has to
be undone.
