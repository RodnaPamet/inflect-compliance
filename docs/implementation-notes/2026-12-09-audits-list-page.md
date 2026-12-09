# 2026-12-09 — Audits page as a standard register

## Design

The Audits page was a hub: a lifecycle panel of six numbered steps, a row of
header links, a cycle picker, and a two-pane list/detail split. It now has the
shape of every other register page:

```
EntityListPage
├─ header: title + count
├─ kpis: KpiStrip of four KpiFilterCards (all / planned / in progress / completed)
├─ filters: FilterToolbar — status, framework, cycle facets + live title search
│   ├─ toolbarLeading: "+ Audit" (canWrite)
│   └─ toolbarActions: Views ▾ (Audit lifecycle / Assessments / Related) + Columns
├─ table: DataTable — title, status, framework, cycle, schedule, checklist,
│   findings, created (hidden by default)
└─ AuditDetailSheet — the old detail pane, in a size="lg" side sheet
```

Filtering is client-side over the list read (`take: 100`). The KPI counts
ignore the status facet and respect the others, so a card always says how many
rows clicking it would show.

## Files

| File | Role |
| --- | --- |
| `audits/filter-defs.ts` | Facet defs, status labels, `auditMatches` (search + facets) |
| `audits/AuditsClient.tsx` | The register page: KPIs, toolbar, Views menu, table, empty state |
| `audits/AuditDetailSheet.tsx` | Detail, checklist, requests and findings, moved out of the client into a sheet |
| `audits/page.tsx` | Server read; seeds filters from the URL |
| `audits/loading.tsx` | List-page skeleton |
| `AuditRepository.ts` | List select adds `frameworkKey`, `auditCycleId`, `schedule`, `createdAt` |
| `messages/{en,bg}.json` | `audits.list.*`, `audits.hub.assessments`; unused hub keys removed |
| `docs/user/**` | Every guide that pointed at the old header links now names the Views menu |

## Decisions

- **Detail is a side sheet, not a route** (owner decision 2026-12-09). Clicking
  a row opens it; `?selected=<id>` still opens it, so links from the cycle page
  and notifications keep working. Closing it removes only `selected`.
- **Every hub link moved into the Views menu, grouped** (owner decision
  2026-12-09): Audit lifecycle, Assessments, Related. The old element ids are
  kept on the menu entries. The six lifecycle steps show only in the empty
  state, where they teach; on a populated register they were noise.
- **The cycle picker became the `cycleId` facet.** The URL key is unchanged, so
  the cycle page's `audits?cycleId=…` link lands on a filtered register. The
  server no longer scopes the read by cycle; the truncation banner says to
  filter by cycle when the workspace has cycles and none is chosen.
- **The NIS2 gap entry stays behind `hasNis2`.** It is an item in the
  Assessments group, rendered only when the flag holds.
- **The phone-layout test was deleted with the split pane it tested.**
  `EntityListPage` carries the 360 px behaviour every other register has.
