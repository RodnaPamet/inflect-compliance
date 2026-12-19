# 2026-12-19 — CRM sales report screens (Inflect Business P11.2)

**Commit:** see the pull request that adds this note.

## Design

P11.2 puts the six figures of the metric dictionary (P11.1a) on one page,
`crm/reports`, a destination of the CRM rail. The server page reads the
report through the usecase the API uses, for the filters in the URL; the
browser then reads the API with the SAME path (`metricsPath`), so the first
paint and every later read are one query.

```
URL (period, from, to, owner, pipeline, currency, metric)
  └─ reportQueryOf ──► CrmReportQuery
        ├─ metricsPath  ──► /crm/reports/metrics?…            (the six cards)
        ├─ recordsPath  ──► …/metrics/<id>/records?…          (the drill-down)
        ├─ exportPath   ──► …/metrics/<id>/export?…           (CSV, same rows)
        └─ listLinkOf   ──► the deal board, the overdue task list
```

`report-ui.ts` holds that mapping and is pure, so the server page, the
client island and a unit test read one definition. A card opens its own
records under the same query, so a headline and its rows cannot disagree.
Open value and stage age also link to the deal board (open deals, the same
pipeline, owner and currency), and overdue tasks to CRM's overdue task list
for the same owner; each deal row opens beside the board, and an invoice row
links to the finance queue for finance only.

The cards use the dashboard primitives: `DashboardLayout`, `KPIStat` for the
single numbers, `ProgressBar` for the share of closed deals won,
`StatusBreakdown` for where the open deals sit, `MoneyTotals` for every
amount (per currency, EUR first, never converted). The drill-down is a
`DataTable` per record kind, paged by the API's cursor.

## Files

| File | Role |
|---|---|
| `crm/reports/page.tsx` | Server read of the first report; refuses a bad period once and reads the default |
| `crm/reports/ReportsClient.tsx` | Filters, saved choice, the open figure, all kept in the URL |
| `crm/reports/ReportFilters.tsx` | Period presets or a custom range, owner, pipeline, currency |
| `crm/reports/MetricCards.tsx` | The six cards |
| `crm/reports/MetricRecords.tsx` | The drill-down table and its export |
| `crm/reports/report-ui.ts` | Query, paths, links and saved filters |
| `crm/_shared/use-crm-list.ts` | `loading` for a first page not yet read |

## Decisions

- **The period and owner persist per workspace in the browser**
  (`crm-report:<slug>`), and a saved period is relative (`last30`, `last90`,
  `last365`), so it means the same thing whenever it is opened. A URL that
  names a period or an owner wins over the saved choice; the saved one
  applies only to a bare visit, once, after hydration.
- **Missing is said, not drawn as zero.** A figure the API marks
  `UNAVAILABLE` shows its reason and what is known beside it; a win rate with
  nothing closed shows no bar and no percentage.
- **Won and accepted value carry "Not money received."** on the card, as the
  dictionary says, so the release gate's €4,800 acceptance reads as accepted
  value and nothing else.
- **The export is the API's**, a link to the CSV route under the same query,
  so it carries the same permission and the same audit row as any other
  caller; the screen adds no export path of its own.
- **The page is MAIN in the page segregation**, a rail destination with no
  back link, as the other CRM rail pages are.
