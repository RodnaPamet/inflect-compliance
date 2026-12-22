-- Islestone module A35c: the bell types of automation rules, and the email type of a
-- rule's own notice (Islestone's sub-phase 5.1a, same licensor; its owner decisions
-- 622 to 624 and 631), each with the module's `PM_` prefix (owner decisions 812 and
-- 842).
--
-- A Prisma client meeting a stored value it was not generated with fails the whole
-- read. No row can hold one of these before every reader knows it: each is written
-- about an automation rule, and no rule can be made before A35d, which comes after
-- this migration.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application. Before one, delete the rows that
-- hold them (`DELETE FROM "Notification" WHERE "type"::text LIKE 'PM_AUTOMATION_%'`,
-- and the same of `NotificationOutbox`).
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_NOTICE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_RULE_HELD';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_LIMIT_REACHED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_AUTHOR_LEFT';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_AUTOMATION_NOTICE';
