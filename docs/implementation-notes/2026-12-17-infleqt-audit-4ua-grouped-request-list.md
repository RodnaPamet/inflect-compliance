# 2026-12-17 — Infleqt Audit 4Ua: the grouped request list

Issue #6444, owner decisions 100 to 104 in `docs/infleqt-audit-roadmap.md`.

## Design

Both request lists, the auditor's (`/audits/requests`) and a client user's
home (`/t/:slug/client`), are now one shape, drawn by the shared
`src/components/evidence-requests/RequestGroups.tsx`:

```
PageHeader
My requests | Team requests          (ToggleGroup, links; ?view=mine / ?view=team)
[client dashboard]                   (client home only; follows the same switch)
FilterToolbar  ............  [Show accepted] [Show details]
▾ FY2025 audit  (2 requests)         (heading button, aria-expanded)
    DataTable: Request ("R-1 - title" link + description) | Status | Due | …
▾ FY2026 audit  (1 request)
    DataTable: …
```

- Groups are folding sections, one per audit, every one open at first;
  folding is held in component state as the set of FOLDED audits, so a
  group that appears later (rows load after mount) starts open too.
- Each group's body is an ordinary `<DataTable>`, so the phone card view,
  virtualization above the threshold and the table's chrome are the
  platform's own. With nothing to show, the list is ONE table carrying the
  loading, error or empty state, never a set of empty groups.
- The switches live in the address: `accepted=1` (default off), `details=0`
  (default on), `view=mine` / `view=team`. The defaults are absent from the
  address, so the plain URL is the default list.
- Pure rules are exported and unit-tested: `groupRequestsByAudit` (groups
  by audit title, requests by number), `withoutFinished` (a status filter
  naming a finished status shows it even with the switch off, so filtering
  for accepted requests never reads as empty), `readRequestListSwitches`,
  `hrefWithParam`.

## Files

| File | Role |
| --- | --- |
| `src/components/evidence-requests/RequestGroups.tsx` | The groups, the title cell, the view tabs, the two switches, the rules |
| `src/components/layout/EntityListPage.tsx` | `body` in place of `table`, for a list page that is not one table |
| `src/components/client/ClientRequestsClient.tsx` | Client home on the grouped list; the dashboard follows the view tabs |
| `src/components/client/ClientDashboard.tsx` | Its own Company / Asked of me switch removed (decision 103) |
| `src/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient.tsx` | Auditor list on the grouped list; "My requests" replaces the Mine filter |
| `src/app/t/[tenantSlug]/(app)/audits/requests/filter-defs.ts` | The Mine filter removed |
| `src/app-layer/usecases/client-evidence-requests.ts` | A client list row carries `number` and `description` |

## Decisions

- **Sections of tables, not grouping inside one table.** The shared table
  has no grouping, and adding a row-model feature would put code into every
  list page's bundle. Aligned sub-rows under a group row would have lost the
  phone card view (the cards show no sub-rows) and virtualization. The cost
  of sections is that each group repeats the column headers.
- **A plain disclosure, not the Radix accordion.** Each group is a
  `<section>` whose heading is a button with `aria-expanded`. The first cut
  used `<Accordion>`, which brought the Radix accordion and collapsible
  (about 32 KB raw) to both lists, and the regrouping it caused in webpack's
  split chunks put the policy page, which shares nothing with either list,
  9.5 KB gzipped over its budget. Measured in one directory against main
  (`next build --webpack`, First Load JS gzipped): main 710.5 / 610.3 /
  541.6 KB (policy page / request list / client home); with the accordion
  720.0 / 628.1 / 552.9; with the disclosure 710.5 / 620.8 / 543.1. No
  budget moves.
- **Both pages stay on `EntityListPage`, which gains `body`** (the
  either-or alternative to `table`), so every list page keeps one shell.
- **One switch for the list and the client dashboard** (decision 103). The
  dashboard's server read already took `?view=mine`; the tabs write that
  parameter, so the page re-renders with both in agreement.
- **"My requests" on the auditor's list is "I ask or am asked".** In an
  audit-edition workspace an auditor is never a requestee (decision 71), so
  for an auditor this is "where I'm a requester", as decided. In Inflect
  Compliance, where colleagues are asked, the same rule gives a requestee
  their own requests, which is where a person doing no fieldwork still lands.
- **The auditor's default view is read once.** A filter change re-renders
  the server page, whose "start on My requests" answer depends on the
  address having no filter; held in state, the default does not flip under
  the person while they work.
- **Finished means accepted for a client, accepted and cancelled for an
  auditor.** A client never sees a cancelled request; on the auditor's list
  the switch says both.
