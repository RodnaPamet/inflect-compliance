# 2026-12-22 — Close and statements hardening review (Inflect Business P18.H)

**Commit:** see the pull request that adds this note.

## Design

P18.H checks P18.1 to P18.3 on their own, and then tries to disprove the
release gate. A year of an ERP-only company closes month by month, its
statements equal figures worked by hand, and a posting into a locked month is
refused by every route. The challenge is "stock and payroll change after the
trial balance looked right".

It ran twice. The first round read each part and wrote one suite per part. The
second ran the whole year through the real usecases, route handlers and
database triggers, with row-level security live. A walk through the screens
followed, on a desktop and a 360 px phone, in English and Bulgarian. The
owner's one-person setting was added after both and has a suite of its own.

The company holds ERP alone, in an organization with the EXPLICIT module
policy. A second organization's workspace and one without the grant are the
other two. Every company, number and filing is synthetic, and no live service
is called. A race that must fall one way is forced by holding the book's lock
in a raw transaction until both callers wait.

## Checks

Commands, against a migrated test database:

```bash
npx jest tests/integration/erp-period-review.test.ts
npx jest tests/integration/erp-period-review-access.test.ts
npx jest tests/integration/erp-period-review-database.test.ts
npx jest tests/integration/erp-period-review-tax.test.ts
npx jest tests/integration/erp-close-approver.test.ts
npx jest tests/integration/erp-assets-review.test.ts
npx jest tests/integration/erp-close-review.test.ts
npx jest tests/integration/erp-statements-review.test.ts
```

| Check | Result |
| --- | --- |
| Eleven months closed, each on its bank balance, depreciation and VAT return; December held until late stock and payroll figures are stated again and signed again (`erp-period-review`) | PASS |
| A €1,200 asset is charged €100 a month to nothing, and the register equals the ledger each month | PASS |
| The balance sheet, income statement, cash flow and equity statement equal the figures worked by hand | PASS |
| A posting into a locked month is refused by every route that posts, and by the database for a raw insert | PASS |
| The year is signed, published and filed as approved; a late bill needs a reopening two people decide; the filed set stays as filed beside its correction | PASS |
| The publication brake stops new packages and nothing else | PASS |
| January takes December's accrual back once | PASS |
| Every handler of the three areas, read from disk: 404 without ERP, 403 with one `AUTHZ_DENIED` row for each refused write, ids of another workspace or book 404 (`erp-period-review-access`) | PASS |
| An API key with every scope, an agent and a job do none of a person's acts | PASS |
| A member lowered or removed after proposing or before approving approves nothing | PASS |
| A workspace that stops holding ERP keeps its records and reaches none until it holds it again | PASS |
| Search, jobs and agent tools offer nothing of a close | PASS |
| Races: two approvers of an asset, a batch, an accrual, a reopening, a lock and a set; a posting against a lock; filed against withdrawn (`erp-period-review-database`) | PASS |
| With the triggers off, a constraint still refuses each of the ten kinds approved by their preparer without the mark | PASS |
| Raw SQL as `app_user` and as the owning role: no record rewritten, nothing deleted, nothing of another workspace changed | PASS |
| A month without postings that owes a charge or a nil VAT return does not close | PASS after fix 8 |
| A reopened month asks for a new VAT return whenever its documents changed, and closes again with a late purchase reported in the month it was found (`erp-period-review-tax`) | PASS after fixes 9 and 10 |
| Two people by default; only the owner changes it, on the record, and one book's setting moves no other (`erp-close-approver`) | PASS |
| With it off, one person approves each of the ten kinds of record, and each is marked for good | PASS |
| Turning it back on while one person approves: approved and marked, or refused | PASS |
| Every other `erp-` and `module-` integration suite and the tenant purge | PASS |
| The screens on a desktop and a phone, in both languages, setting included | PASS after the fixes below |
| A real filing with the Commercial Register or НАП, or a check of a signature | BLOCKED: off by design |
| An accountant's review of the tax caps, statement lines and publication rules | BLOCKED: nobody has done it |
| Production proof | BLOCKED: nothing is deployed or activated |

## Findings

The first round fixed 22 defects and the second 3. The ones that could have
changed a figure or let a step through:

1. **A half-finished approval could be finished on a reversed journal.** An
   asset, a change or a batch is stamped after its journal. When that journal
   was reversed before the stamp, approving again completed the record. It is
   now refused, and a batch is set aside.
2. **An asset could be backdated into a closed month.** So could a change, or
   an estimate that starts in one. All three now need the month open.
3. **An account restricted after approval left the month as a draft journal.**
   A batch is stopped before the ledger instead.
4. **A close could reverse the tax or transfer entry twice**, once by hand and
   once by the close. The reversal is chosen under the book's lock.
5. **Settled foreign items counted towards the limit of a revaluation**, so a
   long-lived book could no longer revalue. Only open items are read.
6. **A document that came in after its month closed held nothing.** It holds
   the next close.
7. **The statements miscounted reversed entries.** A closing transfer taken
   back and posted again showed twice in equity, a reversed opening showed as
   a movement, and cash restated at a new rate showed as money received.
8. **An empty month could close with work still owed**: a depreciation charge
   nobody posted, a stated balance, or a nil VAT return.
9. **An approved VAT return could leave out a document decided later.** The
   VAT line compared account balances, which such a document need not move. It
   compares the documents too.
10. **A reopened month could never close again** when its late document was
    reported in the month it was found. The line accepts that report.

The purge of a deleted workspace also reached the new tables. They are now
retained with the rest of the books (U21).

The screens had two serious faults. Escape in a list cleared the chosen book,
and an account could not be given a statement line. Smaller ones: an error
hidden below the scroll of a long form, a disposed asset still showing a
value, a reopening offered while one waited, and a balance nobody stated shown
as a figure. A month locked by one person also lost that mark on screen once
reopened. All are fixed, with rendered tests.

## Residual risks

Not fixed here, most important first:

- **A book opened in lev whose opening is reversed cannot take a euro
  opening** (`ERP_OPENING_EXISTS`), so its 2026 statements stay blocked. That
  is a ledger decision for the owner.
- A year without approved VAT rules, such as 2027 today, cannot close through
  a run for a VAT-registered book.
- A company that starts mid-year with income already earned is blocked on the
  opening result.
- A package recorded as filed and then refused by the registry has no way
  back. Recording it as filed does not check again whether the set needs a
  correction.
- An approver can withdraw a locked month's approved VAT return without
  reopening the month. The next reopening's list does not name a rejected one.
- A closing entry on a restricted account still needs another person in the
  ledger when the owner lets one person close.
- A close task whose assignee left stays with them. The line itself can still
  be signed by anybody who may.
- A late document may be counted twice in the note of undecided VAT documents.
  The line is held either way.
- Assets are disposed of whole. IFRS, consolidation and maturity splits are not
  built.
- The Bulgarian wording was not read by an accountant, and the dark theme was
  not walked.
