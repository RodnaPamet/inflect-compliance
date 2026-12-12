# 2026-12-12 — Infleqt Audit 3c: a Client manager adds colleagues; the auditor's request-status bell

**Issue:** #6238 (Phase 3 of `docs/infleqt-audit-roadmap.md`; owner decisions 67-70)

## Design

```
client request page ──"Colleagues"──▶ GET  /api/t/:slug/client/colleagues           (manager only)
                                   └▶ POST /api/t/:slug/client/requests/:id/colleagues
                                         addClientRequestColleagues
                                           assertClientMayAddColleagues (2b rule: adds only,
                                           ACTIVE Clients only, five at most, Open/Returned)
                                           createMany requestees → audit row
                                         ├─ bell OPENED            → the people added
                                         └─ bell COLLEAGUES_ADDED  → the requesters (switch)

notifyEvidenceRequestStep (every step bell)
  audit edition?  ── no ──▶ ring as before
        │ yes
        ▼
  recipient asked to answer?  ── yes ──▶ ring
        │ no (an auditor)
        ▼
  membership.evidenceRequestStatusBells ── on ──▶ ring, off ──▶ hold back

notifications page ── RequestStatusBellsSwitch ── GET/PUT /api/t/:slug/notifications/request-status-bells
                                                    setRequestStatusBells (own membership, a person, audit edition)
```

Most of the rule was settled in 2b (decisions 46, 47): only a manager adds,
it only adds, while the company is answering, five at most. 3c adds the act,
its route and its control, and the owner's decision about who hears status
changes.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/client-evidence-requests.ts` | `listClientColleagues`, `addClientRequestColleagues` |
| `src/app/api/t/[tenantSlug]/client/colleagues/route.ts` | The manager's picker list |
| `src/app/api/t/[tenantSlug]/client/requests/[requestId]/colleagues/route.ts` | The add |
| `src/lib/auth/client-paths.ts` | The seventh write template |
| `src/app-layer/notifications/evidence-request.ts`, `src/lib/notifications/stock-notifications.ts` | `EVIDENCE_REQUEST_COLLEAGUES_ADDED`, to the requesters |
| `src/app-layer/usecases/audit-evidence-requests.ts` | The switch applied in `notifyEvidenceRequestStep` |
| `prisma/migrations/20261212140000_membership_request_status_bells` | `TenantMembership.evidenceRequestStatusBells`, default false |
| `src/app-layer/usecases/request-status-bells.ts` | The column's one writer, and its read |
| `src/app/api/t/[tenantSlug]/notifications/request-status-bells/route.ts` | GET/PUT of one's own switch |
| `src/components/notifications/RequestStatusBellsSwitch.tsx` | The switch on the notifications page |
| `src/components/client/ClientRequestDetail.tsx` | The "Colleagues" button and picker |

## Decisions

- **The switch is a column on the membership, not a mute list entry.** The
  workspace's `mutedInAppTypes` is a workspace setting and fails open; the
  owner asked for each auditor's own switch, off by default. A per-membership
  boolean is exactly that, goes when the membership goes, and needs no
  backfill. The dead `UserNotificationPreference` model was not revived.
- **"An auditor" is a recipient the request is not asked of.** In the audit
  edition the people asked to answer are the client's; everybody else a step
  bell reaches is a requester. The filter reads the request's requestees, not
  roles, so it holds whoever the requestees are.
- **Due reminders are not status changes** and still ring both sides; the
  owner's switch covers status changes. Comment bells go through
  `createCommentNotifications`, which no switch or mute list reaches, so
  "comments always ring" needed no code, only a test.
- **The bell to a colleague is written now, though the client frame has no
  bell until 3e.** Every client-bound bell an auditor's act already writes is
  in the same position; 3e gives the client its bell and links.
- **A race past the five-person cap is refused after the insert.** The cap is
  read before the write; two managers adding at once could both pass, so the
  count is read again in the same transaction and a conflict rolls it back.
- **The picker lists names only.** A client user's address is encrypted at
  rest, and a name is what the request page already shows of the people on it.
