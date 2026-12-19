# 2026-12-19 — CRM sales metric dictionary and report API (Inflect Business P11.1a)

**Commit:** see the pull request that adds this note.

## Design

P11.1 asks for a metric dictionary before any dashboard: each figure names
its owner, scope, time basis, denominator, exclusions and freshness, counts
per currency, treats missing as unknown rather than zero, and never presents
won value as cash. The dictionary is code, `CRM_SALES_METRIC_DICTIONARY` in
`src/lib/crm/sales-metrics.ts` (pure and client-safe, so P11.2's screens read
the same object), and `docs/inflect-business/sales-metrics.md` is its reading
for people; a unit test parses the doc's tables and fails when either moves
without the other.

Six figures, each built in `usecases/crm/sales-metrics.ts` from one where
clause that its headline, its records page and its export all read:

| Figure | Where clause |
|---|---|
| Open value | `dealListWhere(outcome: open)`, the board's own |
| Closed win rate | `dealListWhere` with the period as `closedFrom` / `closedTo` |
| Stage age | the open-value clause, median days per open stage |
| Overdue tasks | `crmTaskModuleQuery(view: overdue)`, counted by the task engine |
| Accepted value | accepted revisions whose ACCEPT decision falls in the period |
| Outstanding invoices | issued intents (an effective reference), judged by `invoiceDimensions` |

Nothing is stored. Every figure is rebuilt from its source rows on each read,
so there is no derived total to drift and the plan's recovery step ("rebuild
derived totals from source events") is the ordinary read.

The routes are `crm/reports/metrics` (every figure),
`crm/reports/metrics/[metricId]/records` (the drill-down, cursor-paged) and
`…/[metricId]/export` (CSV of the same rows, at most 10,000, audited
`CRM_METRIC_RECORDS_EXPORTED` with the metric and the row count), each a
literal `requirePermission('crm.view')`.

## Files

| File | Role |
|---|---|
| `src/lib/crm/sales-metrics.ts` | The dictionary, per-currency BigInt money, shares, medians, the report period, invoice standing |
| `src/app-layer/usecases/crm/sales-metrics.ts` | The six figures, records and export |
| `src/app-layer/usecases/task-module.ts` | `moduleTaskWhere` shared by list and the new `countModuleTasksInTx` |
| `src/app-layer/usecases/crm/tasks.ts` | `crmTaskModuleQuery`, the overdue list's own query, exported |
| `src/app-layer/usecases/crm/deals.ts` | `closedFrom` / `closedTo` deal filters; `pipelineOf` exported |
| `src/app-layer/schemas/crm/sales-metrics.schemas.ts` | Query schemas (unknown parameters dropped) |
| `src/app/api/t/[tenantSlug]/crm/reports/metrics/**` | The three routes |
| `docs/inflect-business/sales-metrics.md` | The dictionary for people |

## Decisions

- **Won and accepted value are never cash.** Accepted value says
  `cash: NEVER`; the only money received the report shows is the settled part
  of an issued invoice, from a balance reading. The release gate's €4,800
  acceptance adds €4,800 accepted and nothing settled.
- **Missing is not zero.** Outstanding invoices are `UNAVAILABLE`
  (`BALANCE_NOT_OBSERVED`, `BALANCE_STALE`) when any issued invoice has no
  reading or only one older than a day, with the unread gross beside the
  fresh totals; a win rate with nothing closed and a stage with no deal have
  no figure (`null`), never 0. Settled and outstanding totals count only
  invoices that hold money of that kind, so a reading of nothing paid adds no
  zero entry.
- **The pipeline filter narrows accepted value and invoices only when
  named.** Deal figures need one pipeline (stages belong to it), so they read
  the default when none is named; acceptances and invoices span pipelines
  unless the caller names one.
- **Reopening and correction are shown, not hidden.** A deal reopened after a
  win leaves the closed set (its `closedAt` is cleared) and the win rate says
  how many reopened in the period; an acceptance whose customer date falls
  before the period it was recorded in is counted when recorded and flagged
  late.
- **Finance reads every issued invoice; anybody else the invoices of deals
  they see**, matching the finance queue. A PRIVATE deal of another seller
  never reaches a headline, a drill-down or an export.
- **Stage age reads at most 50,000 open deals and outstanding at most 2,000
  invoices**; more is `UNAVAILABLE` (`TOO_MANY_RECORDS`), never a figure over
  part of the population.
- **A period may be relative.** `days` (1 to 366, default 90) ends today in
  the caller's own zone, and `from` with `to` wins when both are given, so the
  report screen can save "the last 30 days" and read the last 30 days
  whenever it is opened.
- **The records name the quote as printed** (`quoteReference`, Q-0001), and
  the export's quote column is that reference.
- **Refusal sentences are literals**, one per period refusal, so the error
  dictionary collects and translates them; a sentence held in a variable is
  never translated.
