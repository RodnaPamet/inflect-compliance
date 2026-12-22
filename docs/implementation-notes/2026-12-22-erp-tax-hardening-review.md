# 2026-12-22 — VAT and VIES returns hardening review (Inflect Business P17.H)

**Commit:** see the pull request that adds this note.

## Design

P17.H checks P17.1 to P17.3 on their own:

- the VAT decision on each document, and the periods that report it;
- the return, the sales and purchase registers, and the VIES statement;
- the approval, the handoff and НАП's recorded answers;
- the bridge from the registers to the ledger.

It then tries to disprove the release gate. €80 of output tax and €30 of
fully deductible input tax must give €50 to pay, a domestic month has no
VIES rows, every box reconciles, and an undecided document blocks approval.
The challenge is "a late note changes a filed return".

Two suites run the review through the real usecases, route handlers and
database triggers, with row-level security live:

- `tests/integration/erp-tax-review.test.ts`: the late note, НАП's answers,
  periods worked by hand, every box and its documents, the files, the dates
  and the recovery rehearsal;
- `tests/integration/erp-tax-review-access.test.ts`: every tax route (read
  from disk), API keys, stale permissions, races and raw SQL.

A third, `tests/integration/erp-tax-approver.test.ts`, covers the owner's
setting for a second person, which was added after the review.

The workspace holds ERP alone, in an organization with the EXPLICIT module
policy: no CRM, GRC or Audit. A second organization's workspace and one
without the grant are the other two. Every company, number and answer is
synthetic, and no live service is called.

Expected amounts come from the law and the plan, worked by hand. A race that
must fall one way is forced by holding the book's lock in a raw transaction
until both callers wait.

## Checks

Commands, against a migrated test database:

```bash
npx jest tests/integration/erp-tax-review.test.ts
npx jest tests/integration/erp-tax-review-access.test.ts
npx jest tests/integration/erp-tax-packages.test.ts
npx jest tests/integration/erp-tax-approver.test.ts
```

| Check | Result |
| --- | --- |
| Release gate: €80 output and €30 input give €50; a domestic month has no VIES; an undecided document blocks approval (`erp-tax-packages`) | PASS |
| €1,000+€200 of sales and €400+€80 of purchases give €120 to pay | PASS |
| A late note after an accepted return, and a customer number changed since: the filed files, hashes, manifest and counterparty evidence are byte for byte as filed; the affected draft is INVALIDATED; the note is HELD | PASS |
| A second person states the period and the basis; the clerk may not, and a replacement after the deadline is refused | PASS |
| The amendment names the package it amends; the bridge lists the note under corrections of earlier periods and asks for a sign-off | PASS |
| НАП: a receipt closes nothing; a rejection leaves the filing open; a replacement is prepared; a replayed answer changes nothing; no open item, allocation or journal moves | PASS |
| Nil month, EU service sold (box 17 and VIES), EU service received, partial deduction by the year's coefficient, a credit note larger than the month's sales | PASS |
| Unsupported cases, a missing EU VAT number and undecided documents block by reason | PASS |
| One supplier invoice claimed twice, in one month or in two | PASS after fix 1 |
| A document annulled in a later month by its mirror, then reported once more; a further copy blocks | PASS |
| A purchase from a supplier without a Bulgarian VAT number credits nothing, captured or typed | PASS after fix 2 |
| December's annual adjustment is demanded, and the return waits for the month to end in Sofia | PASS |
| Every box of the return equals the sum of its documents | PASS |
| The same revision generated twice gives the same hashes | PASS |
| Malformed files refused: encoding, record length, record count, box mismatch | PASS |
| A name windows-1251 cannot hold blocks, and no file is written with a stand-in | PASS after fix 3 |
| December 2025 reads in leva and January 2026 in euro; November 2025 and January 2027 have no rules (`ERP_TAX_NO_RULES`) | PASS |
| A replacement up to the last second of the deadline day in Sofia, and not one second later | PASS |
| Every tax route: 404 without ERP, 403 with one `AUTHZ_DENIED` row for a reader's write, a key refused for a person's act, another workspace's ids 404 | PASS |
| A membership deactivated or lowered between submission and approval refuses the approval | PASS |
| Search, exports and jobs find or run nothing of a return | PASS |
| Races: two approvals, approval against a new sale, two generations, one incoming number on two returns | PASS |
| Handoff against a withdrawal, and a withdrawal against an approval | PASS after fixes 4 and 5 |
| Raw SQL as `app_user`: self-approval, FILED without an accepted package, a changed file or figure, deletes, another workspace | PASS |
| A filing inserted already handed off or filed; a return given another incoming number than its receipt | PASS after fix 6 |
| Key rotation: a re-wrap of the filer, file and sign-off columns is admitted, and nothing else | PASS |
| The second person is required by default; only a signed-in owner changes that, never an administrator, an API key or an agent, and one book's setting moves no other | PASS |
| With it off, one person approves a return or settles a held decision, and the record says so for good; raw SQL can neither skip the setting nor leave the mark out | PASS |
| Turning it back on while one person approves: approved and marked, or refused | PASS |
| Recovery: withdraw, correct the mapping, regenerate; earlier files and answers stay | PASS |
| Every other `erp-` and `module-` integration suite, the ERP unit suites and the module guardrails | PASS |
| НАП's own validation examples and its checking program | BLOCKED: unreachable from here |
| A real submission, receipt or VIES number check | BLOCKED: off by design |
| An accountant's review of the rules and codes | BLOCKED: nobody has done it |
| Production proof | BLOCKED: nothing is deployed or activated |

## Findings

Fixes 1 to 5 were mutation-checked: each was reverted once, and its named
test failed. Fix 6 was run against a database without it, where its test
failed, and with it, where it passed.

1. **One supplier invoice was deductible in two months.** The duplicate check
   read one period only. An invoice captured in one month and typed in a later
   one was credited twice. A package now reads the included entries of other
   periods with the same number, and blocks (`DUPLICATE_DOCUMENT`) when one
   document (number, day, issuer) is reported more often than it was annulled.
   An annulled document's mirror cancels one report out.
2. **A typed purchase took credit from an unregistered supplier.** A captured
   bill already blocked with `SUPPLIER_VAT_NUMBER_MISSING`; a typed record did
   not. Both do now.
3. **A blocked draft offered files with wrong names in them.** A character
   outside windows-1251 blocked approval, but the draft's downloadable files
   carried `?` in its place. Such a draft now has no files.
4. **A filing could be handed off with no approved package.** A handoff took
   no lock the withdrawal also took, so one started before a withdrawal
   committed after it. Handing off and recording an outcome now take the
   book's lock first (`lockFiling`).
5. **A clerk could withdraw an approved package.** Withdrawing an approved
   package needs the approver's right, asked from a read before the lock. A
   clerk who sent the next version number while an approval committed passed
   without it. The usecase now refuses as stale when the package was approved
   in between.
6. **The database admitted two false filing records.** Raw SQL as `app_user`
   could insert a filing already HANDED_OFF or FILED, and could mark a return
   RECEIVED under a number its receipt does not carry. The trigger
   `erp_filing_obligation_starts_open` and `erp_tax_package_guard` refuse both.

Areas examined with no defect found: the coefficient arithmetic, the box
sums, the VIES grouping, replay by command id, the single live package per
period, and the write-once triggers.

## Residual risks

- The file layouts were checked against НАП's published descriptions as
  recorded in the phase's evidence, not by НАП's checking program.
- A typed record's sign is the person's to get right. A credit note is
  normally negative, but the mirror of an annulled one is positive, so
  neither is refused.
- An annual adjustment is accepted outside December, because deregistration
  needs one. The preparer decides.
- The database does not require an approved package for a handoff. The
  usecase does, under the book's lock.
- The duplicate check compares number, day and issuer. A copy typed with a
  wrong date is not recognised in another month.
- The races not forced by the lock prove the invariant for whichever order
  the database chose.
