# 2027-01-01 — Margin per product and period (Infleqt Audit 8a)

**Commit:** see the pull request for 8a (#6262).

## Design

A margin run is a run of the Phase 7 machinery with the procedure `MARGIN`, so the list of
runs, setting one aside, decisions, a conclusion and its review, follow-ups and the Excel file
are the same code. What differs is the statement and its rows.

- **Its main dataset is the sales file.** `AuditInventoryRun.stockDatasetId` holds the
  SALES_LINES dataset for a `MARGIN` run (a CHECK pairs them). `asAtOn` is the sales file's last
  day. A purchase-costs file, when chosen, is a source with the role `PURCHASES`.
- **One statement over the sales lines**, never the summaries: a file above 1,500,000
  item-months is summed without its months (`PARTIAL`), and the run must work on it.
- **The period** is a month, a quarter or a year, the auditor's choice, of the calendar. A first
  or last period the file covers only in part is said to be partial, with its days.
- **Revenue** is the line's value as the summaries read it (`DATASET_KIND_SPECS.SALES_LINES.value`),
  returns and cancellations netted in. Without VAT: a file whose VAT basis is `INCLUDED` asks for
  the rate, and revenue is divided by one plus it, as the valuation does with a price list.
- **Cost, owner decision of 1 January 2027.** The line's own cost first
  (`SALES_LINES.costValue`: the cost amount, or quantity by unit cost): source `LINE`. For a line
  without one, and only when the auditor chose a purchase-costs file: the average unit cost of the
  same item's purchases in the same period (their value over their quantity, purchases with a
  quantity above zero), times the line's quantity: source `PURCHASE_AVERAGE`. Otherwise the line
  has no cost.
- **A margin is whole or it is not given.** An item's margin in a period is worked out only when
  every one of its lines there has a cost (the summaries' rule: a figure is whole when its count
  equals the lines). Otherwise margin and margin % are null and the row says `COST_INCOMPLETE`,
  with how many lines had one. Margin % is null, `NO_REVENUE`, when revenue is zero or below.
  Nothing missing is ever a zero.
- **What is kept, owner decision of 1 January 2027.** The figures of every period, and of every
  product group in every period (the 200 groups with the largest revenue, the rest added up as
  "other groups", said so), in `figures`. As rows: the 10,000 products with the largest revenue
  over the whole run (outcome `LISTED`, ranked by revenue, then code in byte order), each with its
  total in `AuditInventoryResult` and each of its periods in `AuditInventoryResultPeriod`. 8b's
  exceptions are outcomes of their own with their own 10,000.
- **Rounding.** Every figure is kept in whole millionths, as Phase 7's are, and shown to the cent;
  a percentage is rounded half away from zero to one decimal, on the page only.

## Files

FILES

## Decisions

- **The run table, not a table of its own.** Every act the auditor has on a valuation is keyed on
  the run and its result rows; a second table would need a second copy of each.
- **The same period only, for a purchase average.** Goods bought in January and sold in March
  have no cost from purchases in March. Borrowing an earlier period's average would be a guess of
  how the client holds stock; the row says `COST_INCOMPLETE` instead, and the auditor can ask the
  client for costs on the lines.
