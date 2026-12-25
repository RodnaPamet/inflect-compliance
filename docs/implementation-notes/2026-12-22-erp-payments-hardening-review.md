# 2026-12-22 — ERP payments and cash hardening review (Inflect Business P21.H)

**Commit:** see the pull request that adds this note.

## Design

P21.H checks P21.1 to P21.3 on their own:

- payees, limits and the amounts owed;
- batches, approval, release, the provider's notices and settlement by an
  approved bank match;
- cash boxes, vouchers, counts and the cash forecast.

It then tries to disprove the release gate. Of three approved payments, two
settle: two bills and two reservations clear, the third stays due, and doing
everything again moves nothing. The challenge is a partial batch rejection
and a changed payee at the same time: one line settled, one rejected, one
never answered, and the rejected line's payee changed before the retry.
Only the rejected line may be paid again, and only to a payee a second
person has approved.

Two suites run the review through the real usecases, route handlers and
database triggers, with row-level security live:

- `tests/integration/erp-treasury-review.test.ts`: money, authority and
  recovery;
- `tests/integration/erp-treasury-boundary-review.test.ts`: who may see what,
  the module boundary and the НАП boundary. It reads the payment and cash
  routes from disk, so a new route is checked without being listed.

Every company, person, account and payment is synthetic, and the only
provider is the in-process synthetic one. The release brake and the
provider resolver are mocked as leaf modules. The audit write of one named
action throws once, which simulates a worker that dies.

## Checks

| Check | Result |
| --- | --- |
| Release gate, by the provider and by a bank file: two of three settle, two bills and two reservations clear, the third stays due, and a full replay moves nothing | PASS |
| Challenge: one settled, one rejected, one never answered, and the payee changed before the retry. Only the rejected line returns; the unanswered one keeps its reservation | PASS |
| A payee replaced after approval: nothing is sent until the new one is approved, and only the new account is paid | PASS |
| An expired approval sends nothing; approved again, the batch leaves once | PASS |
| An approver or releaser demoted, stripped of the key or removed after the approval no longer counts | PASS |
| A batch refused whole reserves nothing and is paid once under a new approval | PASS |
| Repeated and late notices, conflicting notices, and a notice after the money moved | PASS (also `erp-payment-dispatch`) |
| A lost answer asked for twice at once, and a crash after the send: one payment each | PASS |
| Nobody approves their own payee, limit, amount, batch, voucher or count | PASS |
| An altered batch does not match its approval; limits and two approvers | PASS (`erp-payment-approvals`, `erp-payment-limits`) |
| Settlement undone, a returned payment, an unclear match, and a raced settlement | PASS (`erp-payment-settlement`) |
| Cash boxes, vouchers, counts and the forecast's arithmetic | PASS (`erp-cash-desk`, `erp-cash-forecast`, `erp-cash-routes`) |
| Recovery: with releases stopped nothing new leaves, while what left is answered for, settled and read | PASS |
| A salary batch read without the payroll key: a count and a total on every batch route, no name, account, label or line; no name or amount in a task or a bell; one figure per currency in the forecast | PASS |
| The amounts owed read without the payroll key: no single salary, and the amount reads as withheld | PASS after finding 1 |
| The audit trail of a salary batch: no single salary | PASS after finding 2 |
| ERP alone: CRM and GRC routes 404, search finds no payment, and ERP declares no job, search source, export or agent tool for payments | PASS |
| A `*` API key is refused (403) on every payment and cash route, because `erp.treasury_view` is held by a person | PASS |
| No ERP grant, or another workspace: 404 on every route, nothing written | PASS |
| A lapsed ERP term: every read answers, every write is refused, nothing written | PASS |
| A legacy workspace works as before and holds no ERP key | PASS |
| НАП: recording a VAT return as accepted creates, approves and pays nothing; the tax waits for a second person. No payment, cash or filing code calls the network or asks for a signing credential | PASS |
| A real bank or a licensed payment provider | BLOCKED: off by design (U12). Each provider is a new sub-processor, and no notice window has started |
| An accountant's reading of the postings, the cash rules and the Bulgarian terms | BLOCKED: nobody has read them |
| Production proof | BLOCKED: nothing is deployed or activated |

Ten mutations of the server's rules were made in memory, and each turned the
suites red: the release brake, the approval's expiry, the approver's
standing, silence read as a refusal, a settled line that may move again, a
payee approved by its author, the salary lines given without the payroll
key, single salaries given to the forecast, a tax amount payable before it is
approved, and the forecast route behind a weaker key.

## Findings

All of these were found by this review or by a separate reading of the code
and are fixed, each with a test that fails without the fix.

1. **Single salaries in the list of what is owed.** `obligationViews` withheld
   the name but returned the amount, the part in payments and the remainder.
   They are null for a withheld salary, and the screen says so.
2. **Salary amounts in the audit trail.** Notice, settlement and return rows
   named the amount. They leave it out when the batch pays salaries.
3. **An old bank file could be uploaded again.** A released file still
   downloaded after one of its lines was rejected and paid by a new batch.
   Export is refused unless every line is still with the bank and none was
   retried (`ERP_PAYMENT_FILE_OUT_OF_DATE`).
4. **An older rejection could override a newer acceptance** when a person
   recorded it, which freed a line the bank had accepted. A person is exempt
   from the clock only for a line nobody has answered for.
5. **Two payees' encrypted accounts could be swapped in the database** without
   the approval noticing. The account is checked against its keyed hash when a
   batch is hashed and when its payments are built (`ERP_PAYEE_ACCOUNT_ALTERED`).
6. **One person could move a cash drawer's ledger balance** with a plain
   journal, or get a count accepted by handing the drawer over and back. The
   drawer's account takes only vouchers, counts, bank matches, openings and
   reviewed reversals, and neither keeper makes a handover. Triggers back both.
7. **A salary or tax payment the bank sent back could not be recorded.** It
   can, and the amount becomes payable again.
8. Smaller ones: a part-paid amount can be closed and replaced; a past
   forecast counts only what had settled by then; a draft no longer blocks an
   approved batch's day limit; a disputed bill is refused on the server; a tax
   or salary settles by itself only when the bank line carries our reference;
   an amount paid outside a batch is flagged; a payee name over 70 characters
   is refused, not cut; a person may take back their own proposed limit; the
   file asks the bank to book each payment as its own debit.

## Residual risks

- A salary batch with one line shows that person's pay as its total.
- Somebody with `erp.bank_view` reads the bank's own statement lines, salary
  payments included. The settling journal on the salaries account carries
  the amount to anybody who reads the ledger.
- Undoing a settlement returns the line to ACCEPTED, also when the provider
  had said nothing or had refused it before the bank showed the money.
- A rejection told after the cash has settled is kept as a conflict and
  changes nothing. A person must read it.
- Under a lapsed term, a bank file already released cannot be downloaded
  again.
- Only a drawer's last handover is remembered. Two in a row, both made by
  other people, hide the first keeper from a count's rule.
- With the bank's one-person approval switched on, one person can match bank
  money to a drawer's account. The match says it was decided alone.
- Undoing a return after the payment was made again leaves both settled. That
  is what the bank then says, and it is audited.
- A changed payee account also stops a sent batch's status from being
  refreshed until the account is corrected.
- NRA tax payments use a file format of their own, so a tax batch has no bank
  file. It is paid by hand or by a provider.
- The synthetic provider answers in ways its author thought of. A real one
  will have others.
- The race tests prove the invariants for whichever order the database chose.
- The reviewer worked in the same session as the authors and is not an
  independent reviewer.

## Reproduce

```bash
npx prisma migrate deploy
npx jest --runInBand tests/integration/erp-treasury-review.test.ts
npx jest --runInBand tests/integration/erp-treasury-boundary-review.test.ts
npx jest --runInBand --testPathPatterns 'tests/integration/erp-(payment|cash)'
```
