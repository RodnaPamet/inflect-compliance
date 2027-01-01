# 2027-01-01 — The exceptions of a margin (Infleqt Audit 8b)

**Issue:** #6263

## Design

A margin run (8a) finds four kinds of exception beside the products it lists. Each is an
outcome of the same run, with its own up to 10,000 rows ranked by the size of its shortfall
(then by code in byte order), and each row carries its product's figures and periods as a
listed one does:

| Outcome | Found when | Shortfall, what a decision speaks of |
| --- | --- | --- |
| `NEGATIVE` | the product's whole margin over the run is below nothing | the loss |
| `BELOW_COST` | some of its sales (quantity above nothing) sold for less than their own cost | by how much those lines fell short |
| `THIN` | a whole margin of nothing or more, but less than the thin share of revenue | the thin share of revenue less the margin |
| `SHARP_MOVE` | between two periods one after the other, each with a whole margin on revenue above nothing, the rate moved by the sharp points or more; the largest move of the product | the later period's margin less what the earlier rate would have made of its revenue (with a sign) |

The thresholds are the auditor's, asked on the form (5% and 10 points offered, owner decision
of 1 January 2027), and kept in the run's parameters. The statement adds four layers after the
periods (`losses`, `thins`, `belows`, `moves`), ranks them in one `found`, and joins each kept
code to its product's figures and periods by a hash. `lib/audit-inventory/margin.ts` holds the
same rules for one product (`thinShortfall`, `marginMove`), and `tests/helpers/margin-reference.ts`
walks them plainly, product by product, against the statement.

Decisions, the conclusion and the review go through `audit-inventory-run-judgement.ts` with a
`MARGIN` kit; a row is raised as a finding or a request as 7f's are (`RAISABLE_OUTCOMES`). The
Excel file and the PDF are 8e's.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270412100000_audit_inventory_margin_exceptions/migration.sql` | The shortfall, below-cost lines and the two days of a move on a result row; the outcomes, their shape and the decision codes in the CHECKs |
| `src/lib/audit-inventory/margin.ts` | The outcomes, decision codes, default thresholds and the two rules for one product |
| `src/app-layer/repositories/AuditInventoryMarginSql.ts` | The exceptions in the one statement |
| `src/app-layer/services/audit-inventory-margin-runs.ts` | Decisions, conclusions and reviews of a margin |
| `src/app-layer/usecases/audit-inventory-run-judgement.ts` | The `MARGIN` kit |
| `src/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginExceptions.tsx`, `MarginConclusion.tsx` | What was found, one exception at a time, and the conclusion |

## Decisions

- **Whole run, not each period, for a loss and a thin margin** (owner decision). One row a
  product keeps the list short enough to decide; a bad month shows as a sharp move.
- **A return is never a sale below cost.** A line taken back for less than it cost is the
  reversal of a sale; counting it would flag every return.
- **The largest move only.** A product moving sharply in several months is one row, with the
  two periods it moved most between; its periods are on the row for the rest.
- **A formula version of its own.** A run made by 8a has no thresholds and found nothing; it
  says it was made by rules since changed, and the page offers to make it again.
- **The decision codes of a margin** are the auditor's usual explanations of a low or falling
  margin: a promotion or discount, stock cleared on purpose, costs booked in another period, and
  how costs were shared out, beside an error and another reason.
