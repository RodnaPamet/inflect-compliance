# 2026-12-27 — Adding imported client data up once (Infleqt Audit 6d)

**Issue:** part of Phase 6 of `docs/infleqt-audit-roadmap.md`. For Phases 7 and 8,
which read thousands of rows and not three million.

## Design

```
an import is COMPLETE ─▶ audit-dataset-summarise ── the imports' own turn
                              │
        one transaction:  by item and month ─▶ by item ─▶ by group and month
                          compare each with the dataset's own totals
                          READY, if it is still COMPLETE and waiting; else nothing
```

`AuditDatasetItem`, `AuditDatasetItemMonth` and `AuditDatasetGroupMonth` are written
once and never changed. A trigger takes a row only while the dataset is COMPLETE and
its summary PENDING. `summaries.ts` says what each figure is for each kind, and the
insert is made from it. `summary-reading.ts` says how one may be read, and refuses by
name what has no answer (below).

**Three tries, and ten stops.** A run counts itself when it takes the dataset. The next
run moves one that was killed to `summaryCutOffs`: a deploy says nothing about the
data, so ten of those are allowed, as an import has. The ten-minute sweep asks again
for a summary that failed or was lost. That is also how the datasets sealed before
this get theirs. After the last the page says so; the data stays imported and
readable, and a partner or a manager can have it start over from the page
(`usecases/audit-dataset-summaries.ts`, audited). That is support's way too: once the
cause is gone, press it; no statement is run by hand.

**Above 1,500,000 pairs of item and month** that table is taken back to a savepoint
and the rest is added up from the lines: `PARTIAL`.

## What a reader is refused

No figure means that the item has no lines, and only that.

| Code | When |
| --- | --- |
| `DATASET_NOT_COMPLETE`, `DATASET_NOT_SUMMARISED`, `TOO_MANY_ITEM_MONTHS`, `KIND_HAS_NO_MONTHS` | There are no months to read (`itemMonths`) |
| `PERIOD_NOT_COVERED` | The month is before the data, not over by its last day, or after a gap between two files |
| `DATASETS_OVERLAP` | Two files whose days meet |
| `DATASET_OPENS_AGAIN` | A later file starts from its own opening balances. They hold all that came before, so it is read on its own. One file with an opening balance for every month is refused too |
| `DATASETS_NOT_ALIKE`, `CURRENCIES_DIFFER`, `VAT_BASES_DIFFER` | Two files that cannot be one: the lev and the euro, with and without VAT |
| `ITEM_HAS_SEVERAL_UNITS` | In one file, or pieces in one and boxes in the other. A closing keeps its value and gives no quantity |

The period is the auditor's word, and the client's rows can end before it, so a closing
also says the last day of the data. It says too whether anybody stated what was there
before: without that it is a change, not the stock.

## Removing a completed audit's lines

Owner decision 197. A partner or a manager, by hand, once the audit is COMPLETED
and there are summaries. `linesRemovedAt` is set, the dataset stays COMPLETE, and
the clean-up of 6a deletes the lines in small steps. From the commit on every read
of a line refuses with `DATASET_LINES_REMOVED` and the day. The lines count towards
the workspace until they are gone (`countLinesHeld`, for 6c's limit).

The question does not promise the client's file: the firm's period may have deleted it
already, or will, and completed old audits are where both happen. The page is told
which (`sourceFile`).

## Measured

On this machine (4 CPUs, 15 GB, an uncapped disk), through the job's own code.
3,000,000 stock movements to add up, beside 9,000,000 lines of three other
datasets, 12,000,000 in the table.

| | 2,900,000 different items | 1,490,000 different items |
| --- | --- | --- |
| How it ended | PARTIAL | READY |
| Time | 117 s | 87 s |
| By item and month | 34 s, then taken back | 34 s |
| By item | 76 s | 41 s |
| Postgres's own memory for it, at most | 365 MB | 289 MB |
| Temporary disk at one moment / written in all | 1.2 GB / 2.0 GB | 0.7 GB / 1.1 GB |
| Change log | 1.8 GB | 1.1 GB |
| The tables it leaves | 1.0 GB, and 0.4 GB to reuse | 0.9 GB |

It fits: the limit is ten minutes, and Postgres has 2 GB in production. The second
column is the largest summary that is kept whole. Two things differ from production:
the disk here is not capped, and to stay inside 6 GB the lines had only their
primary key and wrote no change log of their own. The summary uses no other index.
Two small counts were added after this was measured (`transferValueRows`,
`summaryCutOffs`); it was not measured again.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270312100000_audit_dataset_summaries/` | The tables, triggers, row security, grants, and what a dataset may still change |
| `src/lib/audit-datasets/{summaries,summary-reading}.ts` | What each figure is, and how one is read |
| `src/app-layer/repositories/AuditDatasetSummaryRepository.ts` | Every statement of it, and the only writer |
| `src/app-layer/services/audit-dataset-summary.ts`, `jobs/audit-dataset-summarise.ts` | One run |
| `src/app-layer/services/audit-dataset-{cleanup,sweep,run}.ts` | A deleted dataset's summaries go; missing ones are asked for |
| `src/app-layer/usecases/audit-datasets.ts`, `policies/audit-dataset.policies.ts` | Removing the lines, and what the page is told |
| `src/app-layer/usecases/audit-dataset-summaries.ts` | Having a failed summary made again |
| `src/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/{SummaryState,SummariseAgain,RemoveRows}.tsx`, `removal-words.tsx` | The page |

## Decisions

- **The last update decides about a deletion.** The rows' foreign key does not hold
  a deletion back, so `settle` asks for COMPLETE, PENDING and its own lease. When it
  changes nothing the transaction is taken back.
- **The turn is on the dataset's row**, as for an import, renewed beside the
  transaction because that says nothing until it ends. A deleted dataset keeps its
  holder until the run stops, or an import would start beside it.
- **Nested loops are off too.** The design turned off index scans and parallel
  workers. Postgres expected 13 rows of the item-months this transaction had just
  written, where there were 1,490,000. It chose a hash join all the same; this is
  a precaution.
- **`firstOn` is kept by month as well.** An item's first day is added up from its
  months, so they need it.
- **"With a quantity" for a first or last movement means not zero.** A line of zero
  only corrects a cost and moves nothing.
- **A count of something a kind does not have is NULL**, as its sum is. A column
  this one file lacks counts 0 and sums to NULL.
- **Every sum has its count, transfers too.** `transferValueRows` was left out of the
  design's table: one of two transfer lines without a cost read as value made by
  moving goods.
- **A dataset refused as the same data says what is left of the other now**: its rows,
  none, or nothing any more, and then another try is offered.
- **Clearing turns the query compiler off** (`jit`). With sorting off the last ORDER BY
  has a price at which Postgres compiles first, 0.1 seconds for a query of none. The
  summary tables are gone through only for a deleted dataset.
- **A failed summary raises an error of the job**, unlike a refused file: an
  auditor can ask for it again, but only we can find the cause.
- **The page asks every fifteen seconds**, not three, while a summary is made.
- **Removing asks in a dialog**, for the reason deleting does. It also says that the
  audit is completed, so the file cannot be imported into it again.
- **A reopened audit gets its lines back by deleting the data and importing the
  file again.** While the dataset is there, the same data would be a second copy of
  it, so the import is refused as before.
- **A removal does not free the summaries.** They count towards no limit.

## What 6c takes from here

The summary takes the turn, but not the quiet hours, the pace or a stop on SIGTERM:
one cut off by a deploy is taken back and tried again. `countLinesHeld` has no
caller until 6c sets the workspace's limit.
