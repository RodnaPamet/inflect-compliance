# 2026-12-30: Slow-moving and obsolete stock (Infleqt Audit 7d)

**Issue:** #6258. The ageing of every item of a stock list, its records and its pages.

## Design

```
audit-inventory-ageing ─────────── list, read, make, set aside ─┐
   └─ AuditInventoryAgeingSql (reads the client's data) ────────┼─▶ AuditInventoryRunRepository
audit-inventory-run-judgement ──── decide, conclude, review ────┘   (7c's, the one writer)
audit-inventory-ageing-export ──── the Excel file
        └─ all read through services/audit-inventory-ageing-runs.ts
```

**One statement, held to a plain walk.** `ageingSql` gives the expressions up to `figures`
and `listed`, and 7c's `AuditInventoryRunRepository.add` puts them before its inserts. The
rules are stated once, in the pure `judgeAgeing` (`lib/audit-inventory/ageing.ts`); the
reference walk (`tests/helpers/inventory-ageing-reference.ts`) applies it to every item one
by one, and the integration test compares the two on the design's examples and on random
data.

**Three steps per item.** 1: the age from the last issue (or the last movement of any kind,
when the auditor says so). 2: for an item step 1 calls slow, count back over the receipts
from the newest until they cover the quantity on hand: the goods are no older than the
oldest receipt needed, which protects new goods (decision 200). An item in several units of
measure is aged by step 1 alone and says so. 3: years of stock, the quantity on hand by
what was issued in the last year of the movements, only when they cover at least 90 days.

**"At least" is never an age.** When the movements do not reach back far enough, the age is
counted from the day before they start and marked; such an item is never obsolete, and
whether it is cannot be told is said beside the figures.

**The routes are the valuation's.** A run carries its procedure; `procedureOfRun` sends each
request to its procedure's usecase, and `readRun` refuses another procedure, so a valuation's
reader never reads an ageing as its own.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-inventory/ageing.ts` | The rules, the outcomes, the warnings and the decision codes |
| `src/app-layer/repositories/AuditInventoryAgeingSql.ts` | The statement, the movement types and the facts the form needs |
| `src/app-layer/usecases/audit-inventory-ageing.ts` | List, read, make and set aside |
| `src/app-layer/usecases/audit-inventory-run-judgement.ts` | Decide, conclude and review, now for both procedures |
| `src/app-layer/usecases/audit-inventory-ageing-export.ts` | The Excel file |
| `src/app-layer/services/audit-inventory-ageing-runs.ts` | What the pages and the file read |
| `prisma/migrations/20270401100000_audit_inventory_ageing` | Two more decision codes in the CHECK |
| `src/app/t/[tenantSlug]/(app)/audits/inventory/ageing/` | The list, the form and the result |

## Decisions

- **Five decision codes** (owner, 2026-12-30): needs writing down, written down elsewhere,
  sold since at cost or more, kept on purpose, another reason. Each with a note.
- **A decision speaks of the item's value** (owner, 2026-12-30): how much of it needs no
  writing down. The program proposes no write-down: it finds goods that do not move.
- **Ticked movement types are in no date and no quantity.** A count adjustment is not a sale,
  and a write-off is not an issue that shows demand.
- **The first day's receipts may be an opening balance.** When most of them are of items that
  did nothing else that day, they are taken as one and the page says so.
- **The thresholds are the auditor's.** The proposed 180 and 365 days and two years are a
  starting point; no standard sets them, and the page says that.
