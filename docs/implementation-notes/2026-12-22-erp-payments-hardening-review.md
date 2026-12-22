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
| The amounts owed read without the payroll key: no single salary | **FAIL**, finding 1 |
| The audit trail of a salary batch: no single salary | **FAIL**, finding 2 |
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

Both are about one person's pay. Each has a failing test, marked
`DEFECT (P21.H)`, which passes once the finding is fixed. Neither moves money.

1. **The list of what is owed gives each salary's amount to a reader without
   the payroll key.** `obligationViews` in
   `src/app-layer/usecases/erp/payment-obligations.ts` withholds the label,
   the payee and the source key, but returns the amount, the part in payments
   and the remainder. The forecast gives that reader one total, so the two
   screens disagree. Fix: return those three as null for a withheld salary.
2. **The audit trail names the amount of each salary payment.** Recording a
   salary leaves the amount out on purpose, but the rows for a notice
   (`payment-notices.ts`) and for a settlement, its undoing and a return
   (`payment-settlement.ts`) carry it. The trail cannot be corrected later.
   Fix: leave the amount out when the batch pays salaries.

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
