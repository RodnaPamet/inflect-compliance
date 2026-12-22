# 2026-12-22 — ERP payments and cash (P21)

**Commit:** see the pull request that adds this note.

## Design

Three records keep three questions apart, and no screen or API folds them:
what the books hold (posted balances), what is promised (a payment prepared or
sent) and what is expected (open items, approved taxes and salaries).

```
payee PENDING ─ verified by another person ─▶ VERIFIED
limit PROPOSED ─ another person ─▶ IN_FORCE          (none in force: nothing is paid)
tax or salary amount PROPOSED ─ another person ─▶ APPROVED

batch  PREPARED ─submit─▶ SUBMITTED ─approve (1 or 2)─▶ APPROVED ─release─▶ RELEASED
          ▲ any edit: a new revision, approvals void ◀──────┘
line   PREPARED ─release─▶ DISPATCHED ─▶ ACCEPTED ─bank match approved─▶ SETTLED
                               ├─▶ REJECTED ─(a new line, a new batch, new approvals)
                               └─▶ UNKNOWN  held by a named person, never re-sent
```

**What an approver approves.** The approval names the batch's revision and the
SHA-256 of its content: every recipient with its real account, each amount, the
currency and the day, read back from the stored rows. A keyed seal over the
batch, revision, hash, approver and time is stored beside it. Release reads the
rows again, hashes them again and checks each seal, each approver's standing,
each payee, each open amount, the limit, the day and the expiry. A row changed
behind the application is refused there.

**Who may do what.** Whoever created, edited or submitted a batch is on it for
good, and none of them approves or releases it. A payee, a limit, an amount to
pay and a cash voucher are each decided by somebody else. A drawer is handed on
by somebody other than either keeper, counted by somebody other than its keeper, and a difference is accepted by a third person
(a count that matches the books needs none). The database
refuses each of these too.

**One dispatch.** A batch leaves once (unique row), written before anything is
sent. A lost answer leaves the line UNKNOWN with a person who holds it. The file
is made from the released rows, so downloading it again gives the same bytes and
sends nothing. It stops downloading once any line was refused, retried or paid,
because an old file uploaded again would pay twice.

**Cash clears a liability, nothing else.** A provider's "settled" is an
acceptance with a code. A line is SETTLED in the transaction that approves its
bank match (P20.3), where the open item is reduced, and goes back when that
match is undone or the money returned.

**Filing and paying stay apart.** An amount to pay may name the filing it is
about. Nothing in the filing register writes, approves or releases one, and an
accepted declaration changes no payment (`guide/NAP.md`).

**The forecast** is worked out on every read from those records and stored
nowhere. An item in a live payment is counted once, as the payment.

## Files

| File | Role |
|---|---|
| `prisma/schema/erp-treasury.prisma` | the eleven records |
| `src/lib/erp/payments.ts` | closed lists, approved content, limits, what a notice does |
| `src/lib/erp/payment-file.ts` | the `pain.001.001.03` file |
| `src/lib/erp/payment-provider/` | the provider contract and the synthetic one |
| `src/lib/erp/payment-brake.ts` | release brake; live payments off |
| `src/lib/erp/cash-forecast.ts` | the forecast, pure |
| `src/app-layer/usecases/erp/payment-*.ts`, `cash-*.ts` | the acts |

## Decisions

- **TEST only, held by a CHECK.** A file carries a test bank's paying account
  and says so; a real payment needs the owner's provider decision (U12), a
  migration and a reviewed diff.
- **`pain.001.001.03`** because a Bulgarian bank's public guide documents it for
  SEPA credit transfers. Payments to the state budget use another layout with a
  payment code that no bank here confirmed, so a TAX batch is not exported to a
  file.
- **A changed account is a new payee.** Editing one would carry its
  verification to an account nobody checked.
- **A drawer's ledger account is closed to plain journals.** Only vouchers,
  counts, bank matches, openings and reviewed reversals reach it, or one
  person's journal would go round the voucher's second person.
- **No sweep.** Expiry, a lost dispatch and lateness are read from the dates,
  so nothing depends on a job having run.
- **Approval tasks are ordinary tasks.** They name the batch's number and
  nothing else, because every ERP reader can see a task. Closing one approves
  nothing.
