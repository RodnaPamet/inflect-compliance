# 2026-12-17 — Infleqt Audit 3e part 2: the client user's emails

## Design

Part 1 (#6423) added the three email types and their wording, with no writer,
so a container that did not know the enum values could never meet one (rule 4).
Part 2 writes them, once part 1 is in production.

```
RETURN / REOPEN (transitionEvidenceRequest, after commit)
    └─ emailReturnedRequest ── ACTIVE Clients asked ──► EVIDENCE_REQUEST_RETURNED

evidence-request-due-notification (daily 08:05)
    ├─ bells, both sides, as before
    └─ ACTIVE Clients asked, at each window ──────────► EVIDENCE_REQUEST_DUE

client-request-digest (Mondays 08:10)
    ACTIVE Clients · summary on · live audit-edition workspace
    └─ requests OPEN/RETURNED asked of them ── none? no email
                                            └─ some ──► CLIENT_REQUEST_DIGEST
```

Every email goes through `enqueueEmail`, so it is written in the workspace's
default language and deduplicated by the outbox's key. The keys name the act:
the return's own time, the due window and run-day, the reader and run-day.

The switch is `TenantMembership.clientWeeklySummary`, on by default, with one
writer (`setClientWeeklySummary`). A Client reads and sets it at
`GET`/`POST …/client/notification-settings`, the ninth write the edge admits a
Client, from an "Email settings" button on its requests page.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261217120000_membership_client_weekly_summary/` | The switch column, default on |
| `src/app-layer/usecases/client-weekly-summary.ts` | Its one writer and reader, behind `getClientCtx` |
| `src/app/api/t/[tenantSlug]/client/notification-settings/route.ts` | GET and POST |
| `src/lib/auth/client-paths.ts` | The ninth write template |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `emailReturnedRequest` after a RETURN or REOPEN |
| `src/app-layer/jobs/evidence-request-due-notification.ts` | Due emails to Clients; skips removed workspaces |
| `src/app-layer/jobs/client-request-digest.ts` | The Monday summary |
| `src/app-layer/jobs/{schedules,types,executor-registry}.ts` | Its schedule and wiring |
| `src/components/client/ClientEmailSettings.tsx` | The settings dialog on the requests page |

## Decisions

- **The switch is on the requests page, not in the bell.** Part 1's footer
  said "from the bell". A control inside the shared bell would put code into
  every route's bundle, which part 1 had just measured at 2.2 KB for the bell
  merely appearing in a second frame. The footer now names Email settings. No
  summary had been sent with the old wording.
- **A reopen emails as a return does.** Both leave the request RETURNED and ask
  the client for more; the email's wording ("returned for more") fits both.
- **The summary lists what is asked of the reader, not what a manager can
  see.** Decision 75 says "what waits for them". A manager with nothing asked of
  them gets no summary, even though their list shows the company's requests.
- **Overdue is the client list's own rule** (`isOverdue`, now exported), so the
  email and the page never disagree about a request.
- **Both jobs skip a soft-deleted workspace.** A removed workspace keeps its
  memberships ACTIVE (#3178), and the cross-tenant liveness guard pins both
  jobs into its class. The due job used to bell such workspaces too; it no
  longer does.
- **No auditor email.** Their bell (and, in the audit edition, their own status
  switch from 3c) is their notice; decision 73 names only the client.
