-- The email types of the module's status reports (Islestone module 7.4c): a draft
-- the schedule started waits for its writer, and a report was filed, for its
-- recipient list.
--
-- Readers first (owner decisions 812 and 842): a Prisma client meeting a stored
-- value it was not generated with fails the whole read. Here the reader and the
-- writer come in one release, and the writer is behind `PM_STATUS_REPORT_SENDING`,
-- which is opened only once this release runs in every container
-- (`docs/deployment.md`). While it is closed nothing stores either value.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application. Rows that hold them go first
-- where the switch was open (`docs/deployment.md`).
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_STATUS_REPORT_DRAFTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_STATUS_REPORT_FILED';
