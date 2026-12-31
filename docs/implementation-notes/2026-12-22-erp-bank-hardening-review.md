# 2026-12-22 — ERP bank reconciliation hardening review (Inflect Business P20.H)

**Commit:** see the pull request that adds this note.

## Design

P20.H checks P20.1 to P20.3 on their own:

- statement import through a mapping, and read-only feeds under a recorded
  consent;
- suggestions, proposals, approval, reversal and returned payments;
- the reconciliation of the bank's statement with the ledger.

It then tries to disprove the release gate. A €300 receipt confirmed against
a €480 invoice must leave €180 due and move cash from €1,000 to €1,300, a
replay must change nothing, and a reversal must restore both. The challenge
is "two bank feeds double cash": the same receipt told by a file and by a
feed, beside a second real receipt of the same day and amount.

`tests/integration/erp-bank-review.test.ts` runs the review through the real
usecases, route handlers and database triggers. Row-level security is live,
and an API key holds every scope (`*`). The workspace holds ERP alone, in an
organization with the EXPLICIT module policy: no CRM, GRC or Audit. Every
company, account and transaction is synthetic, and the only bank is the
in-process synthetic one.

The two bank brakes are mocked as leaf modules, so recovery is rehearsed
without an edit. The audit write of one named action throws once inside its
transaction, which simulates a worker that dies before its commit.

## Checks

| Check | Result |
| --- | --- |
| Release gate: €480 less €300 leaves €180; approving again changes no journal, allocation or event; cash €1,000 to €1,300; the reversal is one linked journal, the allocation is stamped and not removed, and both figures return | PASS |
| One date range through a file, then a feed, then the feed again after a cursor rollback: two receipts of €300 on one day with different references survive once each and settle an invoice each | PASS |
| The closing balance of €1,600 ties to the ledger with nothing outstanding | PASS |
| No bank ids and one reference missing: nothing is counted twice, the unclear line waits for a person, and the account reads NOT_RECONCILED until it is decided | PASS |
| A split settlement of two identical amounts, one of them returned two days later: €240 owed, cash €1,240, statement and ledger agree | PASS |
| The commit of a page lost before the cursor's write: no statement, no transaction and no cursor; the next read writes it once | PASS |
| The consent revoked during a read: the page before it is kept, nothing after it is, and the token is gone; a new consent does not repeat it | PASS |
| A STRONG suggestion, the lists, the reconciliation and an unapproved proposal post nothing | PASS |
| Nobody approves a match they proposed, nor undoes one they asked to undo | PASS |
| Imports, matches, approvals and unmatches raced or repeated | PASS (`erp-bank-statements`, `erp-bank-matches`, `erp-bank-posting`, `erp-bank-duplicates`) |
| Exchange differences, fees, overpayments and transfers between own accounts | PASS (`erp-bank-posting`, `erp-bank-reconciliation`) |
| An agent proposes through the shared queue, and a person approves | PASS (`erp-bank-agent-proposals`) |
| ERP only: CRM 404, GRC refused, shared search finds nothing | PASS |
| A `*` API key reads the books and is refused (403) on every bank route tried, because `erp.bank_view` is held by a person | PASS |
| No ERP grant: every bank route 404, usecases refuse; another ERP workspace gets 404 | PASS |
| Stale permissions: a demoted member still reads and cannot import; a member whose bank access is taken away is refused at the next call | PASS |
| Recovery: both brakes on, statement lines unchanged, the cursor back at a verified checkpoint, a posted error undone only by a second person, and the feed catches up without a repeat | PASS |
| НАП: approving a match changes nothing on the invoice, no filing and no authority record; no call to `fetch`; no bank code names an address or a signing credential | PASS |
| Boundaries: ERP declares no job, search source or export | PASS |
| Legacy routes for regressions | PASS: the unit, screen, rule and contract suites, apart from the failures that also happen on `main` in this environment |
| A real bank feed | BLOCKED: off by design (U12). Each provider is a new sub-processor, and no notice window has started |
| Production proof | BLOCKED: nothing is deployed or activated |

Three mutations were made to prove that the suite can fail, each turning it
red: look-alikes never waiting for a person, a revoked consent not checked
when a page commits, and a person deciding their own request.

## Findings

An independent review before this one gave fifteen findings. Fourteen are
fixed, each with a test, in the P20 commits. The ones that touched money:

1. **A line waiting for a person could be counted by a later record of the
   same receipt.** While a feed's line waited, a file telling of it again was
   compared with the earlier receipt only. Now nothing counts from any record
   of it until a person decides, and "different" names every look-alike the
   person was shown.
2. **A wrong decision could not be corrected.** An approver can now separate
   a line that was taken for another, or mark a transaction counted twice as
   a duplicate, and take that back.
3. **A returned payment approved while its match was being undone could take
   the cash out of the books twice.** Both take the book's lock first, and
   the return stops unless the match is still approved.
4. **A gap in a feed disappeared after a rollback.** It is now measured from
   the last accepted page.
5. **A statement of 5,000 equal amounts took 26 seconds**, longer than its
   transaction may last. The comparison is prepared once per line, and the
   import takes about 3 seconds.

Two more came from the repository's own rules during this review: a refusal
in the proposal queue that no longer read the permissions where it is
written, and a test that named the audit table beside a raw update.

## Residual risks

- A new consent is a new origin. When it is given, transactions of one
  amount within three days of the last page read under the old consent wait
  for a person. That is on purpose: the alternative is to guess.
- Undoing a match after the book's currency has changed, with its month
  closed, is not covered.
- The exchange difference and fee accounts, and the Bulgarian bank and
  accounting terms on the screens, have not been read by an accountant.
- A bank account is closed only through the API; no screen offers it.
- The race tests prove the invariants for whichever order the database
  chose. They do not force each order.

## Reproduce

```bash
npx prisma migrate deploy
npx jest --runInBand tests/integration/erp-bank-review.test.ts
npx jest --runInBand --testPathPatterns 'tests/integration/erp-'
npx jest tests/unit/erp tests/rendered/erp
```
