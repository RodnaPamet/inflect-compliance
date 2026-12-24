# 2026-12-22 — ERP issuance, bill capture and open items hardening review (Inflect Business P16.H)

**Commit:** see the pull request that adds this note.

## Design

P16.H checks P16.1 to P16.3 on their own:

- issuance of invoices, notes and voids, with their numbers and renderings;
- supplier bill capture and review, with its duplicate and bank-detail flags;
- posting of both through the P15 posting service;
- open items, allocations, aging, statements and due reminders.

It then tries to disprove the release gate. Four units at €100 net with an
illustrative €80 VAT must give a €480 receivable, €400 revenue and €80 output
tax. One supplier bill imported twice must give one payable. The challenge
is "an issued number is reused": issuance raced, a commit or a rendering
lost and retried from a new session, a posting interrupted, a reminder run
twice, and a differently scanned copy of a bill already posted.

`tests/integration/erp-documents-review.test.ts` runs the review through
the real usecases, route handlers and database triggers. Row-level security
is live, and an API key holds every scope (`*`). The workspace holds ERP
alone, in an organization with the EXPLICIT module policy: no CRM, GRC or
Audit. A second organization's ERP workspace and a workspace without the
grant are the other two, built by `ledgerWorld`. Every company, number and
bank account is synthetic.

Four module mocks stand in for the production seams:

- the three brakes (issuance, bill intake, posting), which are leaf modules,
  rehearse recovery without an edit;
- the renderer throws on demand, mid-issuance or on a later read;
- the audit write of one named action throws once inside its transaction,
  which simulates a worker that dies before its commit;
- the reminder test sink fails once on demand, as a mail server would
  mid-run.

## Checks

| Check | Result |
| --- | --- |
| Release gate: €480 receivable (411), €400 revenue (703), €80 output tax (4532), one customer open item; the same bill captured twice by two people is one bill and one payable of €120 | PASS |
| Issuance raced from three sessions on one source: one number; racing sources never share one | PASS |
| A commit lost before it lands takes no number; the retry from a new session takes the next one and a replay returns it | PASS |
| A rendering interrupted mid-issuance takes no number; one interrupted on a later read returns the same number, SHA-256 and revision 1, also through the route | PASS |
| A posting interrupted before its stamp, retried from new sessions: one source event, one journal, one open item, one reminder, one sink message | PASS |
| A reminder run twice: one reminder and one delivery per item and stage | PASS |
| A reminder queued, then the channel fails, then the item is settled, disputed or part-credited: the next run withdraws each with its reason and sends only what is still owed | PASS after fix 1 |
| A sent or withdrawn reminder never changes (database) | PASS after fix 1 |
| A differently scanned copy of a posted bill: another file hash, flagged `DUPLICATE_NUMBER` against the first, refused at approval even when acknowledged, rejected; both originals and both audit rows kept; one payable | PASS |
| A credit note dated into a closed month is refused; one in the open month posts there, and the closed month's trial balance is unchanged; the invoice is corrected by the note, never voided | PASS |
| Part allocation of that note: €360 left, aged from the invoice's due day; journal and subledger agree | PASS |
| OCR misreads a decimal and an IBAN: both flagged; neither accepted even when acknowledged; a review that skips a flag is refused; nothing posts until approved with the corrected values | PASS |
| ERP only: the sales, bill and aging routes answer; CRM 404; GRC refused; shared search finds nothing | PASS |
| A `*` API key reads and never issues or runs reminders (403 `ERP_PERSON_REQUIRED`) | PASS |
| No ERP grant, and another workspace: routes 404, usecases refuse `MODULE_NOT_GRANTED`/`MODULE_NOT_HELD`, another workspace's book is 404 | PASS |
| Stale permissions: a member demoted to READER is refused at the next call and still reads | PASS |
| Recovery: issuance and bill intake stopped; numbers, renderings, originals and receivables kept; a pending issued document still posts and the subledger agrees; after resume a linked credit note corrects it | PASS |
| НАП: a credit transfer and a licensed postal transfer issue with no receipt; cash, card, a card refund and an unclassified sale are HELD with no number; a held document has no rendering and posts nothing; no call to `fetch` | PASS |
| Boundaries: no ERP server file calls the network (browser-side files exempt, as CRM's rule); ERP declares no job, search source or export | PASS |
| Legacy routes for regressions | PASS: every `erp-` integration suite |
| Real OCR provider, real reminder delivery, real fiscal receipts | BLOCKED: off by design. OCR is a new sub-processor whose notice window has not started; delivery uses the test sink |
| Goods matching against orders and receipts | BLOCKED: needs P25 |
| Open-item screens | BLOCKED: not built in P16 (the API is in place) |
| Production proof | BLOCKED: nothing is deployed or activated |

## Findings

The fix was mutation-checked. Replacing the delivery-time re-read with
"withdraw nothing" makes the named test fail: the run sends 4 and
withdraws 0. Restoring the fix makes it pass.

1. **A queued due reminder was sent stating an amount no longer owed.**
   `runErpDueReminders` queued reminders in one transaction and delivered
   them later, each in a transaction of its own, without reading its item
   again. A run interrupted at delivery (a channel outage) left the
   reminders QUEUED. If the item was then settled, disputed or part-credited,
   the next run sent the stale reminder: the customer was told €480 was
   overdue after paying it, or was chased for a disputed amount.

   Delivery now runs in one transaction under the book lock. It reads the
   queued reminders, then reads their items again as of the later of the
   run's day and the reminder's day (`keptItems`, the aging read). Each
   reminder is sent only when its item is still open, not disputed, and
   still owes the amount the reminder states. Otherwise it is WITHDRAWN with
   a reason: `SETTLED`, `DISPUTED` or `AMOUNT_CHANGED`
   (`reminderWithdrawalReason` in `src/lib/erp/open-items.ts`). The run
   reports `withdrawn` beside `sent`, and the withdrawals are audited
   `ERP_DUE_REMINDERS_WITHDRAWN`.

   Migration `20261222170000_erp_reminder_withdrawal` adds `withdrawnReason`
   and `withdrawnAt` to `ErpDueReminder`. Its CHECK holds the three shapes
   (QUEUED, SENT with delivery, WITHDRAWN with a reason). Its trigger lets a
   reminder move only from QUEUED, to SENT or WITHDRAWN, touching only those
   columns; a sent or withdrawn reminder never changes.

   A reminder withdrawn as `AMOUNT_CHANGED` is replaced at the same stage by
   one stating what is owed now (owner decision, 2026-12-22); a settled or
   disputed one is not. The replacement is committed QUEUED before a second
   pass hands it on, so its id stays the channel's idempotency key, and that
   pass reads the amount again. The run reports `replaced`. Migration
   `20261222171000_erp_reminder_resend` narrows the one-per-item-and-stage
   rule to every reminder but those (a partial unique index).

Also fixed: a supplier-bill upload that was refused, or that lost to the same
file or command sent at once, left its bytes stored with no bill naming them,
and a workspace purge keeps that folder. The bytes are now dropped
(`runWithWrittenFile`), and a command retried while the first was still
running answers as a replay.

Areas examined with no defect found: the credit-note cap (issued notes
count against the invoice), the void rules, the supplier-bill duplicate key
and bank-detail flags, and the allocation and dispute triggers.

## Residual risks

- The aging buckets and reminder stages have not been reviewed by an
  accountant.
- Delivery reads at most 200 queued reminders per run, under one book lock.
  A larger backlog needs several runs. The test sink delivers inside that
  transaction, which is safe only because it is in-process and keyed by the
  reminder. A real channel must deliver after the commit, from the same
  re-read decision, or it holds the book lock for the length of a network
  call.
- The race tests prove the invariants for whichever order the database
  chose. They do not force each order.
- The OCR is the in-process synthetic reader. A real provider's confidence
  and field shapes are untested.
