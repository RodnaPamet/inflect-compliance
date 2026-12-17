# 2026-12-14 — CRM finance issuing and invoice standing screens (Inflect Business P07.3c)

**Commit:** P07.3c, "feat(crm): finance screens to issue, reconcile and follow an invoice (P07.3c)"

## Design

The finance sheet on `crm/finance` gains the screens for P07.3a's issuing
and reconciliation and P07.3b's balances and status facts. Nothing new on
the server.

- **Issue** (`IssueInvoiceModal`): the connections the intent may issue
  through (every connection whose writes are on, or only the intent's issuer
  once one is set), chosen for the person when there is one. The confirm
  posts the connection, the version on screen and a command id kept for the
  opening. The sheet then shows what the book said: issued, refused, not
  sent, or not known yet.
- **Attempts** (`InvoiceAttempts`): every attempt, newest first, with its
  book, its state, why it settled that way and the tag sent with it. An
  UNKNOWN attempt carries a notice that nothing may be sent again until it
  is reconciled.
- **Reconcile** (`ReconcileAttemptModal`): reads the candidates route for
  the attempt (the book's invoices carrying the tag or the intent's figures,
  and whether the search was complete). Finance links one of them, or names
  a book invoice id, or records that it was not issued, with a reason. A
  candidate linked to another entry opens that entry. An UNRESOLVED answer is
  shown in the dialog, the search is read again, and nothing closes.
- **Standing** (`InvoiceStanding`): the dimensions (issued, delivered,
  payment, void, dispute) for every reader of the entry, and for finance the
  observations and facts with Refresh, a balance check
  (`BalanceCheckModal`), a withdrawal of a check, a fact
  (`InvoiceFactModal`) and a retraction of one.

## Files

| File | Role |
| --- | --- |
| `crm/finance/finance-ui.ts` | Wire types, value lists and bodies for issuing, reconciliation, balances and facts |
| `crm/finance/IssueInvoiceModal.tsx` | Choose a book, issue, send a lost answer again |
| `crm/finance/InvoiceAttempts.tsx` | The attempts list and the unknown-attempt notice |
| `crm/finance/ReconcileAttemptModal.tsx` | Candidates, link or not issued |
| `crm/finance/InvoiceStanding.tsx` | Dimensions, history, refresh |
| `crm/finance/BalanceCheckModal.tsx` | Record or withdraw a finance check |
| `crm/finance/InvoiceFactModal.tsx` | Record or retract a delivery, void or dispute fact |
| `crm/finance/IntentSheet.tsx` | Mounts the above as the detail's `can` says |
| `tests/unit/crm/finance-screens.test.ts` | The value lists equal the server's; every body parses with the server's schema |
| `tests/rendered/crm-finance-issue.test.tsx` | Issue, retry, reconcile and standing, rendered |

## Decisions

- **A lost issue answer is sent again under the same command id.** A status
  of 0 or 500 and above means the browser does not know what happened. The
  server replays the attempt for the same command, so sending again can never
  start a second attempt; a new id is minted only when the dialog is opened
  again.
- **The lists and rules are the server's own.** The fact kinds offered, the
  checks that can be withdrawn and the facts that can be retracted are
  computed with the server's pure functions (`factRefusal`, `liveFacts`,
  `liveObservations`) over the history the detail returns, and the unit test
  holds each value list equal to the server's, so a new code fails a test
  instead of rendering a raw value.
- **An unknown code is left out, never shown raw.** An attempt outcome or
  resolution the screen does not know adds no line (its state badge still
  shows), so an older page meeting a newer server shows no message key.
- **Days, not times.** A balance check is "as of" the end of the chosen UTC
  day, a fact or an invoice date that day's UTC midnight; a day not reached
  yet is clamped to now, because the server refuses a time more than five
  minutes ahead.
- **The books are read only when needed.** The sheet reads the accounting
  connections only for an entry that has attempts, may be issued or already
  has an issuer, so a manual entry costs no extra request.
- **Refresh is a button, not a dialog.** A book read takes no input; its
  answer (recorded, unreadable, or a mismatch with what the book says) is a
  notice in the panel.
- **Four primaries.** Each confirm (issue, reconcile, balance check, fact) is
  the one primary action of its dialog; the ceiling in
  `primary-secondary-ratio` moves from 193 to 197 with the reason.
