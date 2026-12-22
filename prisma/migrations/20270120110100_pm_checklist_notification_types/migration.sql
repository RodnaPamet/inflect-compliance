-- Islestone module A33b: the bell and email types of a checklist's sign-offs and of a
-- completed record (Islestone's sub-phases 4.5b and 4.5c, same licensor), each with
-- the module's `PM_` prefix (owner decisions 812 and 842), added readers-first as
-- P9's were (20261218200000): this release teaches every reader the values and
-- nothing writes them. A Prisma client meeting a stored value it was not generated
-- with fails the whole read, which is why the values come a release before any row.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_SIGN_OFF_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_RECORD_COMPLETED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_SIGN_OFF_REQUESTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_CHECKLIST_RECORD_COMPLETED';
