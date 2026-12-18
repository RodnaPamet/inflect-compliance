-- The PM module's bell types (owner decisions 812 and 842; pull request P9 of
-- docs/inflect-business/islestone-module.md).
--
-- Islestone's in-app notification types, each named with the module's `PM_` prefix (decision
-- 842), added readers-first: this release teaches every reader the values and
-- nothing writes them. The module's own writers arrive with its Inbox (A12).
-- A Prisma client meeting a stored value it was not generated with fails the
-- whole read, which is why the values come a release before any row.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type,
-- so the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_ASSIGNED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_WATCH_UPDATE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_DUE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_REQUEST_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_REQUEST_WOKEN';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_WAITING_ON';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_MENTIONED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_DUE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_RETURNED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_COMPLETED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_CALENDAR_CHANGE_NOT_APPLIED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_TIMESHEET_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_TIMESHEET_RETURNED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_TIMESHEET_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_TIMESHEET_REMINDER';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_TIME_OFF_CHANGED_BY_OTHER';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_PAGE_MENTIONED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_PAGE_COMMENTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_FILE_QUARANTINED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_FILE_UNCHECKED';
