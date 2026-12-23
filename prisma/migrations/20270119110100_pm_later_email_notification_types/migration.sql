-- The email types of the PM module's later parts, one release before anything writes them
-- (Islestone modules A33 to A38; Islestone's sub-phases 4.5b, 4.5c, 5.1a, 5.2, 5.3 and 5.4,
-- same licensor), each with the module's `PM_` prefix (owner decisions 812 and 842):
-- checklists' sign-offs and completed records, automation rules own notices and
-- comments on a watched item.
--
-- This release teaches every reader the values and nothing writes them. A Prisma
-- client meeting a stored value it was not generated with fails the whole read, so
-- the bell of a person with one such row would not open while a container of the
-- release before is still running, or after a rollback to it.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_SIGN_OFF_REQUESTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_RECORD_COMPLETED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_NOTICE';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_COMMENTED';
