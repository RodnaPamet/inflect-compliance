# 2026-12-30: A count on another day (Infleqt Audit 7e, part 1)

**Issue:** #6259. The first of 7e's two pull requests (owner decision, 2026-12-30): a test
count brought to the day of a stock list through the client's movements. Cut-off is the
second.

## Design

```
audit-inventory-comparison ─────── list, read, make, set aside ──┐
   ├─ AuditInventoryComparisonSql (reads the client's data) ─────┼─▶ AuditInventoryRunRepository
   └─ lib/audit-inventory/count-comparison.ts (the rules, pure)  │   (7c's, the one writer)
audit-inventory-run-judgement ──── decide, conclude, review ─────┘
audit-inventory-comparison-export ─ the Excel file
        └─ all read through services/audit-inventory-comparison-runs.ts
```

**The rules are pure and in one place.** `compareCount` takes the count's lines with their
entries and place records, the list's quantity and value for each, and the movements of
the days between, summed in SQL per item, place, day, flow and ticked type. Nothing is
worked out in SQL but sums: a count has at most `COUNT_LINES_MAX` lines, so the rules run
in memory, and the run repository keeps every line's row.

**A line has its own day.** The day of its parts, unless a later record of its place
corrects it (7b's `AuditInventoryCountPlace.countedOn`); parts on two days are not
compared. A count at the start of a day stands at the end of the day before
(`C − came in + went out`); one at the end of a day takes that day first
(`C + came in − went out`). Then the net of the days between is added or taken away,
with its sign, towards the list's day, before or after.

**Where it moved.** By place when the movements name places, and only when the transfers of
the item add up to nothing; else by item when the list holds it in one place; else every
place of the item together, when all of them were counted on one day. Otherwise the line
is not compared, with one reason of `COMPARISON_WHY_NOT`.

**Refused, not guessed.** A file whose first-day receipts equal the list's quantity for half
or more of the lines concerned holds the opening stock as receipts
(`OPENING_READ_AS_RECEIPTS`, 409); fewer than half is a warning that names how many. Files
must cover every day once (the ageing's coverage rule), at most five, at most 366 days.

**The whole is said only of the count's own list.** With another list the differences
are about those lines only (`projection: null`). With its own list, the drawn lines go
through 7b-2's `projectionOf` with the decisions applied: nothing is said while a drawn
line is not compared, and the page names those lines.

**Out of date when the count moves.** A comparison's `standsOn` includes the count's
`markOfRecords`, so an entry, a place day or a decision in the count after it makes the
run say "made before the last change", and its conclusion out of date.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-inventory/count-comparison.ts` | The rules, the figures, the decision codes |
| `src/app-layer/repositories/AuditInventoryComparisonSql.ts` | The reads of the list and the movements, each through one condition |
| `src/app-layer/usecases/audit-inventory-comparison.ts` | List, read, make, set aside |
| `src/app-layer/services/audit-inventory-comparison-runs.ts` | The views, rows and the projection |
| `src/app-layer/usecases/audit-inventory-comparison-export.ts` | The Excel file |
| `prisma/migrations/20270402100000_audit_inventory_comparison/` | `AuditInventoryResult.edgeOn` |
| `src/app/t/[tenantSlug]/(app)/audits/inventory/comparison/` | The list, the form and one comparison |

## Decisions

- **Two pull requests** (owner decision, 2026-12-30). Cut-off has its own tables and pages.
- **A decision speaks of the difference in quantity**, not its value: the count's own
  results decide in quantity, and a comparison is judged by the same `projectionOf`.
- **The movement types to leave out are ticked by the auditor; nothing is left out by
  default.** A type that only records the count's differences would cancel them, but which
  type does that is the client's to say.
- **No new table.** 7c's migration already allowed `COUNT_COMPARISON`, `countId` and the
  result columns; one column was added, the edge of the day a line was counted at.
