# 2027-01-01 — Trends and drill-down of a margin (Infleqt Audit 8c)

**Commit:** see the pull request for #6264.

## Design

A margin run (8a) already stores every period, the 200 groups with the largest revenue each over
its periods, and the 10,000 products with the largest revenue each over its periods. 8c draws
from that and works nothing out again:

- **Trends** on the run page: a `TimeSeriesChart` of the margin rate by period, one line for all
  the sales and one for each group chosen (up to four, the three largest at first). A rate is the
  stored margin over the stored revenue, through the same `marginPercent` the tables use; where
  it has none (a line without a cost or a revenue, no revenue, or a group that sold nothing that
  period) the line has a gap. One period draws no chart and says so.
- **A group opened**: a row of the groups table opens a side sheet with the group's figures, its
  rate by period beside all the sales, its periods table, and the products listed under it,
  paged through the results route with `group` (`=name`, or `-` for the lines that name none).

Two counts stand beside the listed products, because they are not the same thing:

- the products with a line in the group (`items`, added to each stored group by the statement);
- the listed products whose LAST sale named the group, counted by the listing.

A product that moved between groups counts in both groups' `items` and is listed under one.

## Files

| File | Role |
| --- | --- |
| `repositories/AuditInventoryMarginSql.ts` | `groupItems`, and `items` on each stored group |
| `repositories/AuditInventoryRunRepository.ts` | `results` by group, `countInGroup` |
| `usecases/audit-inventory-margin.ts`, the results route, the query schema | `group` on a margin's results; refused for any other run |
| `profitability/[runId]/MarginTrends.tsx` | the trend chart, the group picker, the group sheet |
| `profitability/[runId]/MarginParts.tsx` | the figure columns and the products table, shared by the page and the sheet |
| `packages/ui/.../charts/types.ts`, `areas.tsx`, `bars.tsx` | a series' value may be `null` |

## Decisions

- **The rate, not the money, is drawn.** Groups of very different size share one axis only as
  rates; revenue and margin in money stay in the tables beside it.
- **Four groups at once.** More lines on one chart stop being readable, and the colours come from
  five content tokens.
- **A gap is typed.** The chart's shapes already left a gap for a missing value, but the series
  type said `number`, so a caller had to lie or draw a zero. The type now admits `null`, and the
  two readers that compared a value read a missing one as nothing.
- **No formula version change.** `items` is a new field on new runs only; a run made before shows
  no product count for a group, and its figures are unchanged.
