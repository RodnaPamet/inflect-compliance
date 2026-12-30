# 2026-12-29: What stock is carried at against what it can be sold for (Infleqt Audit 7c)

**Issue:** #6257. The calculation, its records and its pages.

## Design

```
audit-inventory-runs ───────────── list, read, make, set aside ─┐
   └─ AuditInventoryValuationSql (reads the client's data) ─────┼─▶ AuditInventoryRunRepository
audit-inventory-run-judgement ──── decide, conclude, review ────┘   the only writer of three tables
   └─ AuditInventoryJudgementRepository, the test count's own
audit-inventory-run-export ─────── the Excel file
        └─ all three read through services/audit-inventory-runs.ts
```

**A run is one statement.** `valuationSql` gives the common table expressions up to
`figures` and `listed`; `AuditInventoryRunRepository.add` puts them before its three
inserts. So a run and its rows are there together or not at all, and nothing of a million
items passes through Node. 7d and 7e can hand the same method their own expressions and
columns.

**The audit is not held while it works.** Check, calculate, then take the audit's row and
ask everything again: that it is open, that each file is complete with its rows. Whatever
changed meanwhile takes the run back by name.

**Nothing is averaged or guessed.** A price is a fraction (P for Pq pieces), each amount is
one expression rounded once, half away from zero, and divided exactly with `div`:
Postgres's own `/` cuts its answer at a number of digits that depends on the operands, and
rounding that again can end a millionth away. What cannot be tested is said, with its value
and one reason; it is never "no problem".

**A decision is about a listed row.** Its key is (run, outcome, rank) and a foreign key
holds it to one. A conclusion stands on a digest of the run's id, the decisions and what
the test counts of the same list found damaged, so a damaged item found later puts it out
of date by itself. Tables, rights, triggers and services are the test count's.

**One turn.** A draw and a calculation share the workspace's lock. Over 200,000 rows it
also waits for imports and summaries, for the quiet hours and for another large one, and an
import waits for it (`takeCalculationPlace`, asked by `nextTurnAt`).

**The pages.** Under `/audits/inventory/valuation`: the list, the form and one valuation,
in one page without tabs, because "tested" has to be read before "above". The form fills
in days and thresholds and says that they are proposals. It leaves the costs of selling,
the discount, the VAT rate and whether a cost includes VAT empty, because a 0 or a "no"
there is the auditor's statement. A refusal names the file it is about (`side`), so it
stands beside that answer. While the server says that an import or another calculation is
in the way, or an answer was lost, the page asks again with the same key for two minutes.

**An item can be worked out again by hand.** The run keeps, for each listed item, the
amount as the client's file has it (`priceInFile`, `laterPriceInFile`, `costInFile` for
`costPieces`). `valuation-steps.ts` turns that and the choices into one line for each thing
that was done, in exact fractions, and the last line is the row's own difference. The
suite holds that on random data. Only those columns make it possible: from a price that
was already rounded the last cent would not come out again.

## How the statement is fast

- `OFFSET 0` keeps the layers apart. Folded together, Postgres works an amount out again at
  each place that names it; that was half of the time.
- The auditor's percentages stand apart from the columns in brackets, so they are
  multiplied out once.
- The last price of an item is the greatest of `[day, fits, price]`, so nothing is sorted by
  the millions, and merge joins are off.
- Only what is worked with is carried along. Names, and prices for one piece, are made for
  the rows that are listed.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270328100000_audit_inventory_runs/` | Three tables; the decision and sign-off tables take a run |
| `src/lib/audit-inventory/valuation.ts` | The rules in words, what is chosen, what is said |
| `src/lib/audit-inventory/runs.ts` | What every calculation shares: limits, codes |
| `src/lib/audit-inventory/valuation-form.ts`, `valuation-steps.ts` | What is typed, read; how an item's figure was worked out |
| `src/app-layer/repositories/AuditInventoryValuationSql.ts` | The calculation |
| `src/app-layer/services/audit-inventory-calculation-turn.ts` | The turn |
| `src/app/t/[tenantSlug]/(app)/audits/inventory/valuation/` | The three pages, and what the register says of a valuation |
| `tests/helpers/inventory-valuation-reference.ts` | The same rules line by line, in fractions, for random data |

## Measured

PostgreSQL 16, one backend, `work_mem` 64 MB, 4 CPUs shared with other work (load 6 to 10).
Whole act, from the request to the answer:

| Stock list | Beside it | Time | Memory of the backend | Temporary files |
| --- | --- | --- | --- | --- |
| 1,000,000 items | 1,000,000 prices | 18 to 19 s | up to 680 MB | 280 MB |
| 1,000,000 items | 3,000,000 prices | 27 to 28 s | up to 660 MB | 430 MB |
| 1,000,000 items | 3,000,000 lines of sales | 28 to 29 s | up to 650 MB | 590 MB |
| 1,000,000 items | 3,000,000 prices and 1,000,000 purchases | 37 to 42 s | up to 880 MB | 730 MB |
| 100,000 items | 100,000 prices, while another session writes lines without a pause | 2 to 3 s | 180 MB | none |

With the machine twice as busy the largest took 43 to 58 s. The limit of the statement is
60 s; past it the run is refused by name and nothing is kept. If that happens to a client,
the statement moves into a job. Reading a run, a page of its rows or the list of runs takes
30 to 100 ms.

## Decisions

- **Two outcomes at once.** An item without a selling price that is carried above its last
  purchase is listed under both, so neither hides the other. "Tested" means against a
  selling price when there is one to compare with.
- **"Its first price is later"** is a reason of its own. The design had "not in the price
  list" for it, which sends the auditor to look for a code that is there.
- **The day decides, then the unit.** When the last day has only lines in another unit, the
  item is not compared; an older price in the right unit would be an old price.
- **A line at amount 0 is free goods** whatever unit cost is beside it, and is no cost.
- **Rounding is allowed for only where a unit cost came from a column.** An amount for a
  quantity is exact.
- **Of an item that cannot be tested itself** (two units, no value, no quantity) no price is
  shown and no sign is given: it would be the price of something else.
- **Not tested cannot be decided about.** There is no difference for a decision to speak of.
  It is in the conclusion's figures.
- **The words are "carried above what it can be sold for"**, on every page and in the file.
  Whether something has to be written down is the auditor's conclusion.
- **Nothing tested is not nothing found.** The figure, the empty table and the list of
  valuations each have a sentence of their own for it.
- **A run's choices are not filled in from the run before it.** The reason to make another
  one is often that a choice was wrong.
- **The guard on the client's data names one more reader**, and holds that it writes nothing
  and asks that what it reads is complete and there.
