# 2026-12-02 — Evidence request bells, due reminders, calendar and digest (#6040)

## Design

Step 11 reuses the existing notification and deadline pipelines; it adds no
schema and no new bell type (9a added `EVIDENCE_REQUEST_UPDATE` and its nine
stock sentences).

- **11a, the bell.** `notifications/evidence-request.ts` holds the audience
  table, the label and the dedupe keys, and writes rows with `createMany`
  plus `skipDuplicates`, publishing only inserted rows (the `comment.ts`
  shape). The usecase rings it after each step commits, in its own
  transaction (`notifyEvidenceRequestStep`, the `emailOpenedRequests` shape),
  so a failed bell never undoes a step. A daily job,
  `evidence-request-due-notification` (08:05 `NOTIFICATIONS_TZ`), reminds
  both sides at 7, 1 and 0 days through `task-due.ts`'s calendar-day windows.
- **11b, the calendar and the digest.** `loadEvidenceRequestEvents` projects
  `AuditEvidenceRequest.dueDate` (its exclusion leaves the projection guard),
  one event per person asked. `calendar-deadlines.ts` scans OPEN and RETURNED
  requests and emits one `DueItem` per requester and per person asked.

## Decisions

- **Audience by sentence** (owner, 2026-12-02). The stored sentences already
  speak to one side ("…was opened for you", "…submitted for your review"), so
  the audience follows them. The 2026-12-01 decision "every requester and
  requestee" holds for the neutral ones: accepted, cancelled and the due
  reminders go to both sides.
- **Dedupe.** A step's key names the act's stamp (`openedAt`, `submittedAt`,
  `decidedAt`, `cancelledAt`), so a retry rings nobody twice while a second
  return still rings. An edit that adds people uses the edit's instant. A due
  key names the window and the local run-day.
- **One calendar event per person asked** (owner, 2026-12-02). The calendar
  holds one owner per event. The push keys its record per user, so the copies
  never collide, and the event `id` carries the user id so the page's keys are
  unique.
- **The digest's `skipped` counts rows, not items.** A request emits up to ten
  items, so `scanned - items` could go negative; scanners that emit several
  items per row now report `rowsEmitted`.
- **ACTIVE members only, at ring time.** Opening already refuses an inactive
  person; a later step or reminder re-reads membership so someone who left in
  between is not rung.
