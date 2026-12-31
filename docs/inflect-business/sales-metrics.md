# CRM sales metric dictionary

The six headline figures of CRM's sales report (Inflect Business P11.1), each
defined once. The definitions live in code, in `CRM_SALES_METRIC_DICTIONARY`
(`src/lib/crm/sales-metrics.ts`), and this page says the same in words.
`tests/unit/crm/sales-metric-dictionary-doc.test.ts` reads both and fails when
a value in a table below differs from the code, so the two cannot drift.

Dictionary version: `2` (`CRM_SALES_METRIC_DICTIONARY_VERSION`). A change to
any definition raises it, and the report answers the version it used.

## The five rules

- **Money is per currency.** Every amount is a list of one total per currency,
  EUR first, then by code. Nothing is converted.
- **Missing is not zero.** A rate or a median over nothing reads
  `NOT_ASSESSED`, never 0. A figure that needs a reading which is missing or
  older than a day reads `UNAVAILABLE`, with what is known beside it.
- **Won is not cash.** Open value, won value and accepted value are promises.
  The only money received the report shows is the settled part of issued
  invoices, from the latest balance reading of the books.
- **A figure is its records.** Each figure is computed from one where clause,
  and its drill-down lists the records of exactly that clause with the same
  filters, so the rows add up to the headline. The export writes the same rows
  under the same permission (`crm.view`).
- **What a customer paid is finance's.** Finance reads what is owed and settled
  on issued invoices. Anybody else reads how many are paid, partly paid and
  unpaid, and no amount.

## Reading the tables

- **Owner**: who answers for the definition. `SALES_LEAD` is the sales team's
  manager; `FINANCE` is whoever holds `crm.finance_review`.
- **Scope**: the records read, always only those the caller may see.
  `PIPELINE_DEALS` is one pipeline's deals (the default pipeline unless one is
  named); `WORKSPACE_DEALS` is every pipeline's, or one when named;
  `CRM_TASKS` is CRM's tasks; `FINANCE_OR_DEALS` is every issued invoice for
  finance and the invoices of deals the caller sees for anybody else.
- **Time basis**: `NOW` reads the records as they are; `CLOSED_IN_PERIOD`
  takes deals whose latest close falls in the period;
  `ACCEPTANCE_RECORDED_IN_PERIOD` takes acceptances CRM recorded in the period;
  `LATEST_BALANCE_READING` takes each invoice's latest balance reading by the
  books' own time.
- **Denominator**: what a rate or a median is taken over. `none` for a sum or
  a count.
- **Freshness**: `LIVE` figures are read from CRM's records on each request.
  `OBSERVED` figures depend on readings of an outside book, each with its own
  time, and a reading older than a day is stale.
- **Cash**: `NEVER` means no part of the figure is money received;
  `SETTLED_ONLY` means only its settled part is.
- **Amounts**: who is given them. `EVERY_READER` is everybody who reads the
  figure; `FINANCE_ONLY` is a person holding `crm.finance_review`, never an API
  key, an agent's key included; anybody else's answer says `amounts: 'FINANCE_ONLY'`.
  An agent run on a finance reviewer's own authority reads what they read.
- **Reopening** and **Late events**: what a record moving back, or an event
  recorded after the fact, does to the figure.
- **Filters**: which report filters the figure honours. A figure that does not
  take the period ignores it.

## Open value (`open_value`)

What the open deals of one pipeline are worth today.

| Field | Value |
|---|---|
| Unit | `MONEY` |
| Owner | `SALES_LEAD` |
| Scope | `PIPELINE_DEALS` |
| Time basis | `NOW` |
| Denominator | `none` |
| Excludes | `WON_OR_LOST`, `OTHER_PIPELINE`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `LIVE` |
| Per currency | `yes` |
| Cash | `NEVER` |
| Amounts | `EVERY_READER` |
| Reopening | `COUNTED_WHILE_OPEN` |
| Late events | `READ_NOW` |
| Records | `DEALS` |
| Filters | `pipelineId`, `ownerUserId`, `currency` |

A deal reopened out of won or lost counts again from the moment it is open.

## Closed win rate (`closed_win_rate`)

Deals won, over deals won or lost, among those that closed in the period.

| Field | Value |
|---|---|
| Unit | `RATE` |
| Owner | `SALES_LEAD` |
| Scope | `PIPELINE_DEALS` |
| Time basis | `CLOSED_IN_PERIOD` |
| Denominator | `CLOSED_DEALS` |
| Excludes | `OPEN_DEAL`, `CLOSED_OUTSIDE_PERIOD`, `OTHER_PIPELINE`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `LIVE` |
| Per currency | `yes` |
| Cash | `NEVER` |
| Amounts | `EVERY_READER` |
| Reopening | `LEAVES_UNTIL_CLOSED_AGAIN` |
| Late events | `CLOSE_TIME_IS_THE_MOVE` |
| Records | `DEALS` |
| Filters | `period`, `pipelineId`, `ownerUserId`, `currency` |

The rate is a count, in basis points, with the won and lost value beside it per
currency. A deal's close time is the time of its move into won or lost, never a
date typed afterwards. A reopened deal leaves the figure until it closes again,
and then counts at its new close. The report also gives how many deals were
reopened in the period and how many moves corrected an earlier one, so a
manager sees when history moved under the rate.

## Stage age (`stage_age`)

How long the open deals have sat in their current stage, per stage.

| Field | Value |
|---|---|
| Unit | `DAYS` |
| Owner | `SALES_LEAD` |
| Scope | `PIPELINE_DEALS` |
| Time basis | `NOW` |
| Denominator | `OPEN_DEALS` |
| Excludes | `WON_OR_LOST`, `OTHER_PIPELINE`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `LIVE` |
| Per currency | `no` |
| Cash | `NEVER` |
| Amounts | `EVERY_READER` |
| Reopening | `AGE_RESTARTS` |
| Late events | `READ_NOW` |
| Records | `DEALS` |
| Filters | `pipelineId`, `ownerUserId`, `currency` |

The median and the oldest age per stage, to a tenth of a day, and the number of
idle deals: those in one stage at least 7 days (`CRM_IDLE_DEAL_DAYS`). A stage
holding no deal has no median. Any move, a reopening included, restarts the
age.

## Overdue tasks (`overdue_tasks`)

CRM's open tasks whose deadline has passed, out of its open tasks.

| Field | Value |
|---|---|
| Unit | `COUNT` |
| Owner | `SALES_LEAD` |
| Scope | `CRM_TASKS` |
| Time basis | `NOW` |
| Denominator | `OPEN_TASKS` |
| Excludes | `DONE_OR_CANCELLED`, `NOT_YET_DUE`, `DELETED`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `LIVE` |
| Per currency | `no` |
| Cash | `NEVER` |
| Amounts | `EVERY_READER` |
| Reopening | `COUNTED_WHILE_OPEN` |
| Late events | `READ_NOW` |
| Records | `TASKS` |
| Filters | `ownerUserId` |

The count is the one CRM's overdue task list shows for the same person, from
the shared task engine. A task on a record private to somebody else is never
counted. The owner filter is the assignee.

## Accepted value (`accepted_value`)

The gross of quote revisions accepted, by when CRM recorded the acceptance.

| Field | Value |
|---|---|
| Unit | `MONEY` |
| Owner | `SALES_LEAD` |
| Scope | `WORKSPACE_DEALS` |
| Time basis | `ACCEPTANCE_RECORDED_IN_PERIOD` |
| Denominator | `none` |
| Excludes | `NOT_ACCEPTED`, `RECORDED_OUTSIDE_PERIOD`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `LIVE` |
| Per currency | `yes` |
| Cash | `NEVER` |
| Amounts | `EVERY_READER` |
| Reopening | `ACCEPTANCE_IS_FINAL` |
| Late events | `COUNTED_WHEN_RECORDED` |
| Records | `ACCEPTANCES` |
| Filters | `period`, `pipelineId`, `ownerUserId`, `currency` |

An acceptance is final, so it never leaves the figure. One recorded in the
period for an acceptance the customer gave before the period began is counted
when recorded and flagged as late. An accepted quote is not money received: it
adds nothing to the settled figure below.

## Outstanding invoices (`outstanding_invoices`)

What the books say is still owed on issued invoices, and what is settled.

| Field | Value |
|---|---|
| Unit | `MONEY` |
| Owner | `FINANCE` |
| Scope | `FINANCE_OR_DEALS` |
| Time basis | `LATEST_BALANCE_READING` |
| Denominator | `none` |
| Excludes | `NOT_ISSUED`, `VOIDED`, `PRIVATE_RECORD_OF_ANOTHER` |
| Freshness | `OBSERVED` |
| Per currency | `yes` |
| Cash | `SETTLED_ONLY` |
| Amounts | `FINANCE_ONLY` |
| Reopening | `LATEST_READING_DECIDES` |
| Late events | `SOURCE_TIME_DECIDES` |
| Records | `INVOICES` |
| Filters | `pipelineId`, `ownerUserId`, `currency` |

An invoice counts once it carries an effective invoice reference. Each is
judged by the invoice standing's own rules (`invoiceDimensions` in
`src/lib/crm/invoice-status.ts`): a voided invoice counts in neither total, and
the latest reading by the books' own time decides what is owed and settled. An
invoice with no reading, or whose latest reading is older than a day, makes the
figure `UNAVAILABLE` (`BALANCE_NOT_OBSERVED` or `BALANCE_STALE`), with the
gross of the unread invoices and the totals of the fresh ones beside it. The
settled total counts only invoices that received money, and the outstanding
total only those that still owe some, so a reading of nothing paid adds no
settled entry.
Finance reads every issued invoice; anybody else reads the invoices of deals
they see, counted by payment state: paid, partly paid, unpaid, not read yet,
read more than a day ago, voided. For them the owed and settled totals are
null, never 0, each record gives its payment state with null amounts, and the
export has a `payment` column in place of `unpaid` and `settled`. The gross
stays: it is the accepted quote's own total.

## The API

All under `/api/t/<slug>/crm/reports/metrics`, each a literal
`requirePermission('crm.view')`, so a workspace without CRM is refused before
the key is read:

- `GET metrics`: the six figures. Query: `from`, `to` (calendar days, both
  included; absent: the last `days` days ending today), `days` (the period's
  length when a day is absent, 1 to 366, default 90, so a saved "last 30 days"
  stays relative), `timeZone` (absent: the caller's own), `pipelineId`,
  `ownerUserId` (a member's id, `me` or `none`), `currency`. A period is at
  most 366 days.
- `GET metrics/<metric>/records`: the figure's records a page at a time, with
  the same query plus `limit` and `cursor`.
- `GET metrics/<metric>/export`: the same records as CSV, at most 10,000
  (409 `CRM_METRIC_EXPORT_TOO_LARGE` beyond, never cut short), audited as
  `CRM_METRIC_RECORDS_EXPORTED`.

Nothing is stored. Every figure is rebuilt from its source records on each
read, so there is no derived total to go stale or to rebuild.
