# 2026-12-29: What stock is carried at against what it can be sold for (Infleqt Audit 7c)

**Issue:** #6257. The server's half; the pages follow.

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
| `src/app-layer/repositories/AuditInventoryValuationSql.ts` | The calculation |
| `src/app-layer/services/audit-inventory-calculation-turn.ts` | The turn |
| `tests/helpers/inventory-valuation-reference.ts` | The same rules line by line, in fractions, for random data |

## Measured

MEASURED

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
- **The guard on the client's data names one more reader**, and holds that it writes nothing
  and asks that what it reads is complete and there.
