# 2026-12-17 — Infleqt Audit 4a: the audit dashboard for one client

Issue #6242. Owner decisions 81-84 in `docs/infleqt-audit-roadmap.md`.

## Design

`/t/:slug/dashboard` asks the workspace's edition first. An audit-edition
workspace renders the audit dashboard. Every other workspace keeps the executive
dashboard, whose cached payload and links are unchanged.

`getAuditDashboard(ctx, { auditId?, now? })` (`usecases/audit-dashboard.ts`) is
one read path that writes nothing:

1. The audits, newest first, capped at 50 for the picker. One more is read so
   the page can say there are more.
2. The audit shown: the one the URL names, which is a 404 when it is not this
   workspace's; otherwise the newest planned or in-progress audit (asked
   directly when the picker's cap hides it); otherwise the newest audit.
3. In one transaction, in parallel:
   - a `groupBy` of the audit's requests by status;
   - an overdue count and a due-soon count;
   - the first ten due-soon rows;
   - a `groupBy` of open findings by severity, and a count of closed findings.

The figures follow the request list's own rules, so a figure never counts a
request its reader could not open:

- An audit reader sees every request except drafts. Drafts are seen only by
  somebody doing fieldwork, and are `null` (not 0) for anybody else.
- Overdue means open or returned, due before today's UTC day. That is the
  list's `overdue` filter, so the tile links to exactly those requests.
- Findings are counted for a reader with `canRead`. Anybody else gets `null`,
  and the page says the role shows no findings rather than "no findings".

The page is a client component given the payload. The picker changes the URL;
the tiles push the request list with its own filter keys (`audit`, `status`,
`overdue=OVERDUE`). It uses `DashboardLayout`, `KpiCard` and `StatusBreakdown`
from the chart platform.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/audit-dashboard.ts` | the figures, the default audit, the caps |
| `src/app/t/[tenantSlug]/(app)/dashboard/page.tsx` | the edition branch, read fresh |
| `src/app/t/[tenantSlug]/(app)/dashboard/AuditDashboardClient.tsx` | the page |
| `messages/{en,bg}.json` | `auditDashboard` |

## Decisions

- **No dashboard of zeros.** A workspace with no audit is `audit: null`, and the
  page says so. Four zero tiles would read as "nothing outstanding" about an
  audit that does not exist.
- **Not cached.** The figures are six indexed reads for one audit, and a request
  moved a moment ago must show. The executive dashboard's SSR cache is
  per-tenant only, so it could not hold a per-reader drafts figure anyway.
- **A submitted request past its date is not overdue.** It waits for the
  auditor, and it is counted there.
- **The due-soon window counts today.** It runs from today through day 30, with
  the bound exclusive at the start of day 31. The count covers every request in
  the window; at most ten are listed.
- **Its own chunk.** The page loads the audit dashboard with `next/dynamic`, so
  its picker and charts are not part of every Compliance workspace's dashboard
  bundle, whose budget is within a few kilobytes.
- **No new indexes.** Every read filters on `(tenantId, auditId)`, which leads
  the request table's unique index and the finding table's `[tenantId, auditId]`
  index. 4H measures the queries at volume.
