# 2026-12-17 — Infleqt Audit 4b: the firm dashboard across clients

**Commit:** see the pull request for #6243.

## Design

An audit firm's organization home, `/org/<firm>`, renders the firm dashboard
instead of the portfolio (owner decision 85). The organization page branches on
`ctx.edition === 'AUDIT'` before any portfolio read and lazy-loads
`FirmDashboardClient` with `next/dynamic`, so the Compliance portfolio pays
nothing for it.

```
org page (AUDIT) ──▶ getFirmDashboard(orgCtx)
                       ├─ listFirmClients(ctx)            whose clients (decision 86)
                       ├─ the caller's ACTIVE memberships of them (one read)
                       └─ per client, 4 at a time, in withTenantDb(tid):
                            readCurrentAudit              which audit (decision 87)
                            readAuditFigures(seeDrafts: false, listUpcoming: 0)
```

`readAuditFigures` and `readCurrentAudit` were taken out of 4a's
`getAuditDashboard`, so a client's row and the client's own dashboard count the
same rows by the same code. The firm figures are always the draft-free ones:
what clients have been asked.

The edition rule now admits the console root: `''` joined
`AUDIT_EDITION_ORG_PAGE_ROOTS`, and `orgEditionHome` is `/org/<firm>` rather
than `/org/<firm>/tenants`, so a refused organization page lands on the
dashboard. The legacy access baseline row `org-page:(root)` moves from REFUSE
to ADMIT for the audit-firm profile; nothing else moves.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/firm-dashboard.ts` | The usecase: clients, memberships, per-client figures, totals, order |
| `src/app-layer/usecases/audit-dashboard.ts` | `readAuditFigures` / `readCurrentAudit` extracted for both dashboards |
| `src/app/org/[orgSlug]/(app)/FirmDashboardClient.tsx` | Totals, the per-client table, the empty states |
| `src/app/org/[orgSlug]/(app)/page.tsx` | The audit-edition branch |
| `src/lib/edition/edition.ts` | The console root admitted; the firm's home moved |
| `src/components/layout/OrgSidebarNav.tsx` | The home item reads "Dashboard" for a firm |

## Decisions

- **Figures only where the reader is a member who reads audits.** Row-level
  security binds the workspace, not the person, so `withTenantDb` alone would
  read any client in the organization. The usecase reads the caller's own
  ACTIVE memberships first and resolves their permissions there
  (`permissionsForMembership`); without a membership, or without
  `audits.view`, the row says why (`NOT_A_MEMBER`, `NO_AUDIT_VIEW`) and is
  counted in no total. An org Owner or Admin normally holds an ADMIN
  membership of every client through provisioning, so the gap is the exception.
- **A total over nothing is null, not zero.** With no client counted, the
  totals are null and the page says no client has an open audit; a firm with
  no client at all is pointed at Clients.
- **One workspace at a time, four at once.** Each client is a short
  transaction of its own (the portfolio drill-downs' shape); the client list is
  already capped by `listFirmClients`, and its `truncated` flag is shown.
- **Rows without figures sort last**, then by name; rows with figures by
  overdue, then waiting for review, then name (decision 88).
- **The usecase refuses a non-audit organization** as a backstop; its only
  caller is the audit-edition branch of the organization page, so it is
  classified as BEHAVIOUR rather than as an audit-only gate (the page it sits
  on is shared with the Compliance portfolio).
