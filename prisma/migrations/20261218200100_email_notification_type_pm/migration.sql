-- The PM module's email types (owner decisions 812 and 842; pull request P9 of
-- docs/inflect-business/islestone-module.md).
--
-- Islestone's email notification types, each named with the module's `PM_` prefix (decision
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
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_ASSIGNED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_CONFIRM_ADDRESS';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_ACCEPTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_DECLINED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_MERGED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_INTAKE_RECEIVED_ACK';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_WAITING_ON';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_NOTIFICATION_DIGEST';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_MENTIONED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_REQUESTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_REVIEW_RETURNED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_TIMESHEET_RETURNED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_PAGE_MENTIONED';
