# 2026-12-17 — Infleqt Audit 4H: the dashboards at volume

**Commit:** see the pull request for #6245.

## Design

Two tests hold the three dashboards (4a audit, 4b firm, 4c client):

- `tests/integration/dashboards-at-volume.test.ts` seeds a firm of 20 clients,
  each with a current audit, reads every dashboard over a handful of requests,
  then adds the volume of decision 93 (1,000 requests in the first client, 200
  in each other) and reads them again. Every figure is asserted against the
  seeded rows by the dashboards' own rules, the second read must send exactly as
  many statements as the first (decision 94), and each read must finish inside
  `CEILING_MS`.
- `tests/e2e/audit-dashboards.spec.ts` opens each dashboard on the seed's audit
  firm, empty and then with an overdue request, one due soon and a draft
  (decision 96).

Statements are counted through `observeQueries` in `src/lib/prisma.ts`: the
existing `$on('query')` hook, which already watched for slow queries, also
fans out to registered observers. The extended client the app uses has no
`$on`, so the hook on the base client is the one place every statement passes.

## Files

| File | Role |
| --- | --- |
| `src/lib/prisma.ts` | `observeQueries`: observers of every statement, held on `globalThis` beside the cached client |
| `tests/integration/dashboards-at-volume.test.ts` | Figures, statement counts and time at volume |
| `tests/e2e/audit-dashboards.spec.ts` | The three dashboards in the browser |
| `tests/e2e/audit-firm-session.ts` | The firm's sign-in and client invitation, shared with the client exchange spec |
| `src/app/org/[orgSlug]/(app)/FirmDashboardClient.tsx` | No selection column on the firm table: it has no bulk action |

## Decisions

- **Counted, compared with itself.** The test does not pin a number of
  statements; it requires the read at volume to send as many as the read over
  three requests. A per-request or per-row read makes the two differ (a planted
  per-row count turned 10 statements into 20), while a change that adds one
  constant statement to a dashboard does not fail a test that is about volume.
- **A warm first read.** The first read of a workspace also loads what is
  cached for it after (two statements per workspace), so each dashboard is read
  once before the baseline is counted.
- **The time ceiling is generous** (3 s at 1,000 requests, where the reads take
  tens of milliseconds): it is there for a missing index or a per-row read, not
  to grade a runner.
- **No index was needed.** The existing ones cover every filter the reads use
  (`[tenantId, auditId, number]`, `[tenantId, status, dueDate]`, the
  requestee's `[tenantId, userId]`, the finding's `[tenantId, auditId]`), so
  decision 95's migration was not used.
- **The browser test reads only its own row of the firm dashboard.** Other
  specs open clients in the same seeded firm at the same time, so the firm's
  totals are not this test's to assert.
