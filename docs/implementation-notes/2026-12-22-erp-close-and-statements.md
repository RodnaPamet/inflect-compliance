# 2026-12-22 — Fixed assets, the monthly close and annual statements (Inflect Business P18)

**Commit:** see the pull request that adds this note.

## Design

A month is closed on what every source says, by two people unless the
workspace's owner decides that one is enough for that company. A year's
statements are prepared from closed months, and prepared again when one opens.

```
FixedAsset ── components, schedules (accounting, tax), who carries the cost
   │  a month's batch: prepared → approved by another person → one journal
   ▼
ledger, receivables, payables, VAT, fixed assets, bank, payroll, stock, trial balance
   │  one checklist line each: a reading, its hash, a signature on that hash
   ▼
ErpCloseRun   OPEN → PROVISIONAL (frozen) → LOCKED (another person) → REOPENED
   │  the period closes in the locking transaction
   ▼
ErpStatementSet   DRAFT → PENDING_APPROVAL → APPROVED → SUPERSEDED
   │  signatures on the exact content hash
   ▼
ErpPublicationPackage   a hashed list; a person files it and records the number
```

**Fixed assets.** An asset is drafted from a supplier bill, a journal or an
opening record and approved by another person, which posts the purchase out of
the account it was booked on. Each component has an accounting and a tax
schedule. A charge is cumulative: what is due up to the month, less what was
charged. A month run twice is due nothing, and an asset approved late catches
up. Tax charges are stored and never posted. Transfers, impairments, changed
estimates and disposals are proposed and approved as records of their own.

**Closing.** Starting a close opens a task for each checklist line that
applies. Closing entries (accruals, prepayments, exchange differences, the
December transfer) are proposed by one person and posted by another. Bank and
stock have no ERP source yet, so their balances are stated by one person and
approved by another whenever their accounts hold anything. Payroll is read from
the month's pay runs (P23, below), or stated the same way by a company that
runs it elsewhere. A freeze
stores the month's figures and names what does not agree; it stops no posting.
The lock reads everything again and refuses if a figure moved, a line is
unsigned or a source does not agree.

**Payroll.** A month with a pay run in ERP is compared from its runs, regular
and corrections, by accrual date. Each liability is set beside what the
month's payroll journals moved on the accounts of the map the run was approved
with. Nobody states its balance. A run still to be decided, an approved run
whose journal is missing or waits as a draft, and a month with somebody
employed and no approved regular run each hold the close. A correction that
owes nothing has no journal and holds nothing. Where a run paid fewer than
three people, the reading says only whether each liability matches: in what is
signed, frozen or refused for everybody, on screen for everybody without the
pay key. One such run hides the whole month's amounts, because the total less
the other runs would show them.

**Reopening.** Only the latest closed month opens again, on a request another
person approves. VAT packages and statements made from it that nobody approved
yet are sent back. Approved ones are kept as issued and listed for correction.
The old close is kept as REOPENED and the next one is a new revision.

**Statements.** A set holds the balance sheet, income statement, direct cash
flow and equity statement under the national standards (НСС). Every balance
goes to a line or is listed as unmapped, and an unmapped balance or a failed
check blocks submission and approval. A PROVISIONAL set reads frozen months; a FINAL one needs
the year's months closed. Prior-year figures come from ERP's approved set or
from filed figures a second person approved. Figures filed in lev are divided
by 1.95583 line by line, and the rounding is shown as its own amount.

**One person.** A book needs a second person until the workspace's owner turns
that off, per company. The setting covers every approval in this phase: assets
and their changes, a month's charge, the lock, stated balances, closing
entries, reopenings, profiles, prior-year figures and statement sets. A record
approved by the person who prepared it is marked `approvedAlone`, and keeps
the mark after the setting is turned back on.

## Tables and lock order

Twenty-one tables, in three schema files. All are kept by the tenant purge (U21),
and `app_user` has no DELETE on any of them.

| Schema file | Tables |
| --- | --- |
| `erp-assets.prisma` | `ErpAssetClass`, `FixedAsset`, `FixedAssetComponent`, `FixedAssetSchedule`, `FixedAssetAllocation`, `FixedAssetEvent`, `ErpDepreciationRun`, `ErpDepreciationLine` |
| `erp-close.prisma` | `ErpCloseRun`, `ErpCloseSnapshot`, `ErpCloseItem`, `ErpCloseImport`, `ErpCloseAdjustment`, `ErpPeriodReopening`, `ErpCloseApproverSetting` |
| `erp-statements.prisma` | `ErpReportingProfile`, `ErpStatementMapping`, `ErpStatementComparative`, `ErpStatementSet`, `ErpStatementSignature`, `ErpPublicationPackage` |

1. The book's advisory lock, `erp-book:<bookId>`, comes first. It is the key
   the ledger, VAT and the period close already take, so a posting and a lock
   of the same month never interleave.
2. The record is then read again and compared with the version the person saw.
3. A journal is posted in the ledger's own transaction, never inside one that
   already holds the lock. The asset, batch or closing entry is stamped in a
   transaction after it. If the process stops between the two, approving again
   finishes the record, and no second journal is posted.

## API

Under `/api/t/{slug}/erp/books/{bookId}/`. Reads take `erp_accounting.view`.
Preparing, signing and freezing take `accounting_manage`. Approving, locking
and deciding a reopening take `accounting_approve`. Recording a filing number
takes `filings_manage`. Every write is a person's, never a key's or an agent's.

| Root | What it serves |
| --- | --- |
| `assets` | The register, classes, changes, charges, roll-forward and the CSV export |
| `depreciation` | A month's batch: prepare, read, approve, discard |
| `close` | Runs, signatures, freeze, lock, snapshots, closing entries, stated balances, reopenings, and the owner's approver setting |
| `financial-statements` | Catalogue, profiles, mappings, comparatives, sets, files, line drill-down, signatures, publications |

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/{assets,close,statements}/` | Pure rules: charges, tax caps, readings, snapshot, line catalogue, builder, publication facts |
| `src/app-layer/usecases/erp/{assets,close,statements}/` | The commands and reads |
| `src/app-layer/usecases/erp/books.ts` | `closeErpFiscalPeriod`, narrowed to an empty month that owes nothing |
| Migrations `20261224100000` to `20261224103000` | The task link value, then the tables, guards and constraints of each part |
| `src/app/t/[tenantSlug]/(app)/erp/{assets,close,financial-statements}/` | The screens |

## Decisions

- **A signature covers a reading, not a month.** It holds the hash of the
  figures, blockers and facts it was given on. When they move the line goes
  STALE, and stays so until a person signs again, even if the figures move
  back.
- **A refusal keeps what it found.** A refused lock still commits the stale
  lines. A batch whose source moved is discarded and a statement set is sent
  back. Each error is thrown after the commit.
- **Late documents belong to the next close.** The check for unposted work
  looks back to the book's first month, so a bill that arrives for a closed
  month holds the next close.
- **The database holds the separation too.** A constraint ties the mark to the
  people: a record approved by its preparer must carry `approvedAlone`, and
  nobody else's may. A trigger refuses the mark unless the book's newest
  setting allows it. A trigger also refuses a period that closes without its
  run or opens without an approved reopening.
- **Only the owner may let one person decide** (owner decision, 2026-12-22).
  An administrator who approves is refused, on the record. It is a setting of
  its own, apart from P17's for VAT returns, so a company may need two people
  for one and not for the other. Each change is a numbered row that is never
  rewritten. Approvals read it under the book's lock, so turning it back on
  and a lone approval never cross.
- **The ledger's own rule is not lifted.** A closing entry on a restricted
  account still waits for another person in the ledger, whatever this setting
  says.
- **Approved statements are corrected, never edited.** The first reason for a
  correction stands until a new approved revision replaces the set.
- **Exchange differences go to a valuation account**, never to a control
  account, and are taken back on the 1st of the next month.
- **A signature names a role and a document.** The signatory's name stays in
  the signed copy, kept by reference and SHA-256.
- **Taxable profit is left to P19.** It reads the frozen month under
  `inflect-erp-provisional-close/1`, never the live ledger.

## Assumed, for an accountant to confirm

The tax caps, the statement catalogue and the omission rules are marked
`NOT_REVIEWED` in code, and the publication facts `TO_BE_CONFIRMED`.

Fixed assets:

1. The seven tax categories and their annual caps, and that category VI needs
   a stated rate. A rate above its cap is refused, never lowered.
2. Accounting depreciation starts the month after the asset is put in service,
   and tax depreciation in that month.
3. Both sides are straight line. The last month takes the rounding cent, the
   month of a disposal is charged and the next is not.
4. The tax rate applies to cost until the cost is used up. An impairment has no
   tax effect, and a disposal gets no tax treatment.
5. A disposal takes cost and accumulated depreciation out against the proceeds
   account, with the difference to gain or loss.
6. No low-value threshold is enforced. The approver decides what is an asset.
7. An opening record posts nothing: the ledger's opening balances must already
   hold its cost and depreciation.

The close:

8. The accounting year is the calendar year, so the result is transferred only
   in December.
9. The person proposing the transfer chooses the result account. Any balance
   sheet posting account is accepted.
10. The transfer splits an account by dimension only where the account requires
    one.
11. A person states the closing exchange rate and its source. It is not checked
    against the ECB or БНБ.
12. Every open foreign receivable, payable and bank balance counts as monetary,
    advances included.
13. A VAT-registered month needs an approved return before it locks, even when
    nothing happened in it.
14. Corporate and deferred tax are typed by hand until P19.
15. Any latest closed month may be reopened, whatever its age and whatever was
    published from it.

The statements:

16. The НСС lines, their order, labels and signs, and the default places in the
    cash flow and equity statements.
17. Which size of company may leave out which component.
18. The channel and deadline of each year. For 2026 no deadline is recorded.
19. Lev comparatives are converted line by line.
20. Receivables and payables are not split into up to and over one year.
21. Other changes in equity are not split by nature, and the prior year has no
    equity table.
22. A final set needs all twelve months closed. Months before the book's first
    period count as closed when that period falls in the year and nothing is
    posted in them.

## Not built

- Assets, tax depreciation or charges in lev: the register starts in January
  2026.
- Declining-balance or units-of-production depreciation, revaluation, and
  leases.
- Statements under IFRS, consolidated statements, and the text of the notes,
  the activity report and the audit report, which are attached by reference.
- Sending anything to the Registry Agency, or checking a signature.
- Bank and stock as live sources of the close.

## Risk assessment

**Class: SIGNIFICANT** (four migrations). The tables are new and hold nothing
on arrival. Three changes reach what exists:

- **`closeErpFiscalPeriod` closes only an empty month that owes nothing.** Until now one approver
  closed any month. A month with postings, documents still to post, entries to
  reverse or a close under way now answers 409 `ERP_PERIOD_NEEDS_CLOSE_RUN`. A
  book with one person in accounting closes such a month only once the owner
  has said one is enough. A period that
  is already closed stays closed.
- **A closed period can open again.** Its row was one-way. It now moves back,
  only with an approved reopening and only while no later month is closed.
- **`CLOSE_ITEM` is a new task link value.** A container built before it cannot
  read a row that holds it, so the migration must be live everywhere before
  anybody starts a close. Rows exist only once a workspace holding ERP starts
  one.

What to watch: `ERP_CLOSE_LOCK_REFUSED` audit entries naming the same line
again and again, statement sets with `correctionRequiredAt` set, and batches or
closing entries that are posted and not stamped, which the next approval
finishes.

## Rollback

- **Stop publication packages:** set `ERP_PUBLICATION_ACTIVE` to false in
  `src/lib/erp/statements/publication-brake.ts`. New packages answer 409
  `ERP_PUBLICATION_PAUSED`; reading, filing and withdrawing go on.
- **Stop postings:** set `ERP_POSTING_ACTIVE` to false in
  `src/lib/erp/posting-brake.ts`. This stops every ERP journal, assets and
  closing entries included. There is no separate brake for the close.
- **Roll the application back:** redeploy the previous image. The tables stay,
  unread. The period trigger stays as well, so the previous version cannot
  close a month with postings: the trigger refuses it as an unhandled error.
  Leave those months open until the fix ships, or replace the trigger function
  in a forward migration. Do not drop the tables. They are statutory records.
- **If `CLOSE_ITEM` links exist**, the previous image fails task reads that
  meet one. Roll forward in that case.
