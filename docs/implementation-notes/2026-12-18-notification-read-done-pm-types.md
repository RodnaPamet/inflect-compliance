# 2026-12-18 — The bell's read and done times, and the PM module's types (P9)

**Commit:** P9 of the Islestone module map (`docs/inflect-business/islestone-module.md`).

## Design

Decision 812 keeps one bell: the PM module writes Platform's `Notification`
and `NotificationOutbox`. Islestone's Inbox needs two things the bell lacked,
a time a row was read and a Done state, and its own types. P9 adds them
readers-first, so A12 can write them without a second deploy.

- `readAt` follows `read` by trigger, so a container on the previous release
  that writes only `read` keeps the pair true; a CHECK holds them together.
- `archivedAt` is Done. The bell lists no Done row; since A12f the PM module's
  Inbox sets it, on the caller's own PM rows.
- 21 in-app and 13 email types, each `PM_`-prefixed (decision 842), each
  enum's values in a migration of their own.

## Files

| File | Role |
|---|---|
| `prisma/migrations/20261218200000_notification_type_pm` | The 21 `NotificationType` values |
| `prisma/migrations/20261218200100_email_notification_type_pm` | The 13 `EmailNotificationType` values |
| `prisma/migrations/20261218200200_notification_read_archived` | `readAt`, `archivedAt`, trigger, CHECK, backfill, index |
| `prisma/schema/enums.prisma`, `automation.prisma` | The values and columns |
| `src/app-layer/repositories/NotificationRepository.ts` | The bell skips Done rows; `markAsRead` names `readAt` |
| `tests/guards/pm-notification-types-writers.test.ts` | Only the module's one bell writer writes a `PM_` type (A12b; until then a guard held that nothing did) |
| `tests/integration/notification-read-archived.test.ts` | The trigger, the CHECK, Done rows, PM rows by the held module |
| `tests/guardrails/enum-member-order-matches-migrations.test.ts` | The two signed-off pins grow by the appended values |

## Decisions

- **A trigger, not every writer.** Several writers set `read` (the bell's
  route, bulk paths, jobs); a trigger keeps them all right, old containers
  included, where naming `readAt` in each would miss one.
- **Backfill with `createdAt`.** A row already read has no read time; its
  creation time is the earliest honest bound and keeps the CHECK valid.
- **Appended, not ordered by family.** Both enums were already signed off as
  drifted; appending moves no existing ordinal, and nothing orders by them.
- **No writer yet.** The values exist so A12's writers and readers deploy
  together without an enum migration mid-roll.
