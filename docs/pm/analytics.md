# Analytics and forecasts

What the module measures from the record of its work items, what a dashboard shows, and how it answers "when will these items be done?". The rules are owner decisions 66, 76, 309 to 337 and 730, recorded in [ADR 0014](adr/0014-analytics-and-forecasting.md).

The words are ADR 0006's: Analytics, Throughput, Cycle time, Lead time, Age, Cumulative flow, Burn-up, Time waiting, Dashboard, Widget, Forecast. Never Velocity, Burn-down, Confidence or Projection for these.

## The record is the source

Every measure reads `WorkItemTransition` (decision 310): an item's picture right after it was made or changed its state, cycle, milestone, project, deletion, waiting on or estimates. Only a database trigger writes it, the application may only read it, and its rows outlive the item's purge. Nothing computed is stored, cached or audited, so history is shown as it stands: a past week's figure can change after a reopen or a deletion. `WorkItemTransitionRepository` is the one place with SQL against it; the rules are the pure files in `src/app-layer/domain/pm/analytics/`.

### Arrivals

An item that an import made ([imports.md](imports.md); decision 730) carries the import's id on its first row. That row is an arrival: not a creation, not a completion and not a start. An imported item counts from what happens to it afterwards, and the lead-time chart leaves it out.

## Definitions

- **Completion** (decision 311): an entry into a completed state that nothing undid later. An item counts once, on the day of its last entry. A reopened item counts at its later completion; a cancelled one never.
- **Cycle time** (decision 312): from the first start to the completion. **Lead time**: from the creation to the completion. **Age**: how long an open, started item has been started.
- **Elapsed working time** (decision 313): the time between two moments less every whole day that is not a working day in the item's own calendar.
- **Percentiles** are nearest rank: every value shown happened.
- **Throughput**: completions a day or a week. **Cumulative flow**: at the end of each day, the items in scope by category. **The burn-up**: the scope and what is completed, in items, or in points or hours when every team in scope estimates in that unit.
- **Time waiting** (decisions 76, 317 and 336): how long open work waited on a person, as the one named in "Waiting on" or as a reviewer asked in an open step. A firm named there (8.4h) is a party of its own, for the time it was named; its people's waits are not added to it. Time in the backlog is left out.

## What counts, and for whom

- **The list's filters** apply (decision 315). State, category and due date are set aside, since each measure owns them, and the answer names what it set aside. Project, team, initiative, cycle and milestone are judged as recorded at each moment; every other filter by the item's values now.
- **Visibility**: a row counts only while its recorded project is visible to the reader. A deleted project never counts; an archived one's history does.
- **Days** are cut in the time zone of the scope's working calendar (decision 316): one team's, or the workspace's.
- **No measure is grouped by a person** (decision 330), but for time waiting, by whom an item waited on.
- **Time waiting**: every person reads their own row. Everyone's rows and the totals need `pm_analytics.people`; without it the answer does not hold them. A removed member's waits are one row without a name. A key, an agent or a job reads no row at all.

## Routes

| Route | Answer |
|---|---|
| `GET /pm/analytics/counts` | open and started now; completed and created in the window |
| `GET /pm/analytics/throughput` | completions a day or a week, and the median week |
| `GET /pm/analytics/durations` | cycle time or lead time, with age |
| `GET /pm/analytics/flow` | cumulative flow, and the burn-up |
| `GET /pm/analytics/waiting` | time waiting |
| `GET /pm/analytics/forecast` | below |
| `GET`, `POST /pm/dashboards`; `GET`, `PATCH`, `DELETE /pm/dashboards/:id`; `PUT /pm/dashboards/:id/widgets` | dashboards |

All ask `pm_analytics.view`. The keys are `view`, `share` and `people`: Owners and Admins hold all three, Members the first two, Viewers `view`. A window is at most 366 days (400 `ANALYTICS_RANGE`). Over 50,000 completions, 20,000 items in a flow or 50,000 items under a filter the answer is a 422 `ANALYTICS_TOO_LARGE` with the count, never a cut one.

## Dashboards (decisions 326 to 329)

`/pm/analytics` shows the default dashboard, which is a composition in code (`src/lib/pm/analytics/default-dashboard.ts`), or the one the reader opened last in this browser. A saved one is at `/pm/analytics/dashboards/<id>`.

- **Personal or shared.** Whoever reads analytics keeps up to 50 personal ones; `pm_analytics.share` makes a shared one. Only its creator changes a dashboard. A module administrator may delete somebody's shared one (`DASHBOARD_MODERATED`). When a member is removed, their personal ones go and their shared ones stay.
- **A widget** (at most 24) is one of the charts, the counts, time waiting or the forecast, with its own filters and window. It stores no figure: each viewer's own read fills it, so one shared dashboard can show different figures to different people.
- **A layout write** replaces the whole list on the version read (428 without it, 409 `VERSION_CONFLICT`).

## Forecasts (decisions 318 to 325)

"When will these open items be done?" The answer is three dates, by which the work is 50, 85 and 95 % likely to be finished, never one promised date; the chance by the scope's due date; and what it is based on. The code is pure (`src/app-layer/domain/pm/forecast/`); no language model takes part.

- **The history**: the completions a working day of the last 12 weeks (4, 8 or 26 can be asked), of the projects that the open items belong to, or of the team or the workspace.
- **10,000 trials** draw days from that history until nothing is left. The seed is made from the inputs, so the same data on the same day gives the same answer; the answer names it.
- **The share** of the pace that goes to this work is 100 % unless the reader picks 75, 50 or 25. No new items are assumed. Both are said.
- **It refuses** with the counts and no date (decision 319): nothing open, fewer than 20 completions, fewer than 20 working days of history, or a 50 % date more than two years away. Under 50 completions it says that the range is wide.
- **How forecasts held here** (decision 325): the same question replayed over the last 52 weeks, shown once at least 10 of the replays can be scored.
- **Where**: a section on a cycle, a goal and an initiative, one line on a project and a milestone, and the Forecast button of the list for its current filters.
- **Calibration**: `tests/pm-perf/forecast-calibration.test.ts` replays every project of the seeded workspace and holds the 85 % date to between 80 and 90 % of the time. That data is made up; it says nothing about a real workspace's.

## The operator's weekly numbers

Once a week the deployment counts how much the module was used, over every workspace that holds it: items created and done, active people, agents' proposals approved and refused, and how far forecasts were off, by the same replay as "How forecasts held here", for each team's next ten items. They are numbers on the operator's metrics and name no workspace, team or person; nothing is stored and nothing leaves the deployment. What each means is in [06-business-kpis.md](../observability/06-business-kpis.md), "The PM module's week". The code is `usecases/pm/weekly-numbers.ts`, run by the job `module-weekly-numbers`.

The tests are `tests/integration/pm-analytics.test.ts`, `pm-analytics-record.test.ts`, `pm-analytics-waiting.test.ts`, `pm-dashboards.test.ts` and `pm-forecast.test.ts`, with the pure rules in `tests/unit/pm/analytics-*.test.ts` and `tests/unit/pm/forecast/`.
