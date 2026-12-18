# 2026-12-18 — Infleqt Audit 4Uj: a release date

**Commit:** see PR (Infleqt Audit 4Uj, #6453)

## Design

A draft evidence request can carry the day it is sent by itself. On that day
the draft is opened exactly as its scheduler's own click on Open would open
it: the same usecase, the same checks, in their context.

```
form / request page / list batch ──▶ POST …/evidence-requests/release  (or the form's create / PATCH)
                                      setEvidenceRequestRelease → scheduleReleaseInTx
                                        OPEN rule + people rule for every draft, then write
AuditEvidenceRequest.releaseOn, releaseNotifyByEmail, releaseScheduledByUserId, releaseScheduledAt

hourly 08:02–20:02 NOTIFICATIONS_TZ ──▶ evidence-request-release job
    drafts with releaseOn ≤ today, grouped by (tenant, audit, scheduler, email choice)
    resolveMemberContextWithReason(scheduler)  ── refused ──▶ recordFailure(SCHEDULER_NOT_…)
    openEvidenceRequests(ctx, ids, { dueOn: today })
        └─ refused as a group ─▶ each draft alone ─▶ refused ─▶ recordFailure(reason) or leave
recordFailure: clear the date, keep releaseFailedOn / releaseFailure, audit row, bell
               to the requesters and the scheduler
```

The database holds the shape. The four schedule columns are set together
(CHECK `…_release_whole`), only a draft carries them (`…_release_draft_only`),
and a BEFORE UPDATE trigger clears them, and any failure record, whenever a
request leaves draft, so opening by hand, cancelling, and any later writer
lose the date without knowing about it. A failure is a day and a code from a
closed list (`…_release_failure_shape`, mirrored by `RELEASE_FAILURES`).

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261218210000_audit_evidence_request_release_date/` | Columns, CHECKs, the leaves-with-draft trigger, a partial index for the job's scan |
| `src/lib/audit-evidence-requests/release.ts` | Pure rules shared by page and server: day parsing, tomorrow-to-a-year, the failure list, refusal → failure mapping |
| `src/app-layer/usecases/audit-evidence-requests.ts` | `scheduleReleaseInTx`, `clearReleaseInTx`, `setEvidenceRequestRelease`; create / update carry `release`; `openEvidenceRequests` takes `release.dueOn` from the job; the view's `release` / `releaseFailure` |
| `src/app-layer/jobs/evidence-request-release.ts` | The release job: group, resolve the scheduler, open, fall back per draft, record failures |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/release/route.ts` | Schedule or clear for drafts of one audit, all or none |
| `…/audits/requests/_components/ReleaseFields.tsx` | The day and email fields, and the dialog the page and the list open |
| `…/_components/RequestActions.tsx`, `RequestFormPage.tsx`, `RequestsClient.tsx`, `[requestId]/RequestDetailClient.tsx`, `src/components/evidence-requests/RequestGroups.tsx` | Schedule / change / take off; the form section; the list's batch act and the date under the status; the page's fact and failure notice |
| `src/app-layer/notifications/evidence-request.ts`, `src/lib/notifications/stock-notifications.ts` | The `EVIDENCE_REQUEST_RELEASE_FAILED` bell |

## Decisions

- **The scheduler acts, re-read on the day (136).** Not the system user: a
  release is somebody's act and the audit trail, the opening email's sender
  and the request's `openedByUserId` name them. A refused scheduler is a
  failure, never a fallback to the job's own authority, which would open a
  request nobody could open.
- **`openEvidenceRequests`, not a copy.** The job calls the Open usecase with
  `release.dueOn`, which adds one check: each draft is still one this caller
  scheduled for that day or earlier. A draft somebody opened, cancelled or
  re-dated between the scan and the opening is refused `RELEASE_CHANGED` and
  left alone; it is a person's later act, not a failure.
- **Hourly from 08:00, not once (137).** The first run of the day is the
  release; the later ones only catch what a deploy or a restart across 08:00
  held back, so a missed tick costs an hour, not a day.
- **One act per audit, scheduler and email choice.** Each person asked gets one
  email for the drafts released together, as a bulk Open sends. A refused group
  is retried one draft at a time, so one draft that can no longer be opened
  holds back nobody else's.
- **A failure is recorded, not retried (138).** The date is cleared on a draft
  still carrying the same day and scheduler (a conditional update), so a person
  who re-dated it meanwhile keeps their day. An error that is not about the
  request (the database, the mailer) leaves the date for the next hourly run.
- **The email choice is not in the audit row.** The audit-payload lint rule
  reads any `…Email…` value as a person's address; the choice lives on the
  request (`releaseNotifyByEmail`), and the opening's own audit row records
  `released: true` and the day.
- **The list's batch act is per audit table.** `RequestGroups` already renders
  one table per audit, so selection, and so every batch act, is one audit's by
  construction; the server still refuses mixed audits (`MIXED_AUDITS`). Only the
  chosen drafts the server offers Open on are sent; the server asks again, all
  or none.
- **The form sends a change only.** Saving an edited draft sends `release` only
  when the day or the email choice changed, so an unrelated edit does not make
  the editor the scheduler.
