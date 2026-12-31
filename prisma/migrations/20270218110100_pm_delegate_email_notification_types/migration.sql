-- The email types of an agent session on a work item (Islestone module 6.3), one
-- release before anything writes them (owner decisions 812 and 842): somebody
-- else put an agent on the person's item, an agent asks the person, and an agent
-- session ended.
--
-- This release teaches every reader the values and nothing writes them. A Prisma
-- client meeting a stored value it was not generated with fails the whole read.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_DELEGATE_STARTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_DELEGATE_QUESTION';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_DELEGATE_ENDED';
