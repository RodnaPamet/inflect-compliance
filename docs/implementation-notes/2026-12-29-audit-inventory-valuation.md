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
in the way, or an answer was lost, the page asks again with the same key for four minutes. The page and the Excel file word
what was found through one module (`valuation-words.ts`), so they cannot differ.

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
| `prisma/migrations/20270331100000_audit_inventory_runs/` | Three tables; the decision and sign-off tables take a run |
| `src/lib/audit-inventory/valuation.ts` | The rules in words, what is chosen, what is said |
| `src/lib/audit-inventory/runs.ts` | What every calculation shares: limits, codes |
| `src/lib/audit-inventory/valuation-words.ts` | What a valuation says, in sentences, for the page and the file |
| `src/lib/audit-datasets/warning-words.ts` | What an import said of a file, beside the figures made from it |
| `src/lib/audit-inventory/valuation-form.ts`, `valuation-steps.ts` | What is typed, read; how an item's figure was worked out |
| `src/app-layer/repositories/AuditInventoryValuationSql.ts` | The calculation |
| `src/app-layer/services/audit-inventory-calculation-turn.ts` | The turn |
| `src/app/t/[tenantSlug]/(app)/audits/inventory/valuation/` | The three pages, and what the register says of a valuation |
| `tests/helpers/inventory-valuation-reference.ts` | The same rules line by line, in fractions, for random data |

## Measured

PostgreSQL 16, one backend, `work_mem` 64 MB, 4 CPUs shared with other work (load 3 to 6).
Whole act, from the request to the answer, with the statement as it is merged:

| Stock list | Beside it | Time | Temporary files |
| --- | --- | --- | --- |
| 1,000,000 items | 2,800,000 lines of sales | 50 s | 670 MB |
| 1,000,000 items | 2,800,000 lines of sales and 2,800,000 purchases | 65 to 73 s | 1 GB |

An earlier build of the statement, which did not look for cancelled sales nor list as much,
took 18 to 19 s for a million items and a million prices and 2 to 3 s for 100,000 of each.

The statement may take 60 s, or 180 s when it reads more than 200,000 rows; the transaction
around it 210 s. Past that the run is refused by name and nothing is kept. If that happens
to a client, the statement moves into a job. Reading a run or a page of its rows takes up to
100 ms.

The Excel file of the largest run there can be (six outcomes at 10,000 rows, 9 MB) takes 20
to 26 s and about 800 MB of memory in the web process while it is made.

## Decisions

- **Two outcomes at once.** An item without a selling price that is carried above its last
  purchase is listed under both, so neither hides the other. "Tested" means against a
  selling price when there is one to compare with.
- **"Its first price is later"** is a reason of its own. The design had "not in the price
  list" for it, which sends the auditor to look for a code that is there.
- **The day decides, then the unit.** When the last day has only lines in another unit, the
  item is not compared; an older price in the right unit would be an old price.
- **A line at amount 0 is free goods** whatever unit cost is beside it, and is no cost.
- **The last purchase is its amount for its quantity.** The unit cost counts only where one
  of the two is missing: it is the rounded one. So the rounding allowed for is half of the
  last decimal of whichever column was used, for the quantity of the list or of the purchase.
- **A price without a first day is of the price list's own day.** So a list from after the
  stock's day gives later prices, and the form warns of it.
- **An item with only a later price is compared with it**, when later prices are used at all,
  and carries a note. To leave it out would hide goods that became cheaper.
- **Really sold is sold less returned.** Sales that came back in full are taken out line by
  line, so a cancelled sale is neither a price nor a quantity. Credit notes on the price
  alone stay in the price and are shown.
- **To be above the last purchase is a reason to look, not a finding.** Average cost,
  transport and customs do that every day. The page says so, and `OTHER_COSTS` is the answer
  for it. The register's own "last cost" (7a) is still the unit cost of the last movement:
  it answers another question there.
- **A sign is worth a row of its own only when it can hide something**: a lower price later,
  returns, cancelled sales, free goods, rows that even out. The others are shown where there
  is a difference. Signs are counted for each comparison, because one item can have the
  same one in both.
- **Percentages are of what is carried above zero.** Items below zero, or without a value,
  would make a part larger than its whole; they are told apart.
- **What starts is counted in an hour, not what is kept.** A calculation that finds nothing
  to compare was as much work. It counts in the process, as every other limit of the
  product does.
- **Nothing is added to a finished run, for every role.** A trigger lets rows in only from
  the transaction that wrote the run.
- **Of an item that cannot be tested itself** (two units, no value, no quantity) no price is
  shown and no sign is given: it would be the price of something else.
- **The Excel file is read in parts**, a thousand rows in a transaction, because 60,000 rows
  with their decisions take longer than one transaction may. The run never changes; a
  decision made meanwhile is left out by its time, so every sheet says the same.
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
