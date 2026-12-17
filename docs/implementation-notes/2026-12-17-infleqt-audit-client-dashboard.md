# 2026-12-17 — Infleqt Audit 4c: the client dashboard

**Commit:** see the pull request for #6244.

## Design

A client user's home (`/t/<client>/client`) is still the request list (decision
65); since 4c the list carries the Client's dashboard in its KPI slot, above the
filters (decision 89). The page reads it on the server with
`getClientDashboard(ctx, { view })` and hands it to `ClientRequestsClient`,
which renders `ClientDashboard` as `kpis` of its `EntityListPage`.

```
client home page ──▶ loadClient (getClientCtx) ──▶ getClientDashboard
                                                     where = clientEvidenceRequestWhere(ctx)
                                                           ∧ audit PLANNED | IN_PROGRESS     (decision 91)
                                                           ∧ asked of me, for view MINE      (decision 90)
                                                     groupBy status, overdue count,
                                                     due-soon count + list, returned list   (decision 92)
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/client-dashboard.ts` | The figures, read through the 2b scope |
| `src/components/client/ClientDashboard.tsx` | View switch, tiles, the returned and due-soon lists |
| `src/components/client/ClientRequestsClient.tsx` | Renders the dashboard in the list's KPI slot |
| `src/app/t/[tenantSlug]/client/page.tsx` | Reads `?view=mine` and the dashboard on the server |

## Decisions

- **The scope is the 2b where-builder, unchanged.** The dashboard counts
  exactly what the list below can show: a contributor's scope is already the
  requests asked of them, so their view is fixed at `MINE`, and drafts,
  cancelled requests and findings never reach it.
- **The view is the address.** The switch is two links (`ToggleGroup` with
  `href`), so the server reads the choice and no client fetch is added.
- **The tiles do not filter the table.** The table lists every audit, open or
  completed; the tiles count open audits only. A tile that filtered the table
  would show a different number of rows than it says. The lists link each
  request to its page instead.
- **Nothing asked is `figures: null`.** A row of zeros would read as "all
  done" (4H's rule); the dashboard says nothing has been asked yet.
- **The due-soon window is a constant of its own** (`CLIENT_UPCOMING_DUE_DAYS`,
  30), not imported from the firm's audit dashboard: that module reads
  findings, and nothing in the Client namespace's import graph should.
