-- Islestone module A38a: comment by email's bells and email (Islestone's
-- sub-phase 5.4d, its owner decisions 714 and 715, same licensor), each with the
-- module's `PM_` prefix (owner decision 812). A comment on a watched item is off
-- by default, bell and email; a reply that was not posted is told in the bell
-- alone, so `EmailNotificationType` gets the first only.
--
-- A row carries the first value only once a member turned it on, and the second
-- only while `PM_EMAIL_COMMENTS` is open, which no deployment has done.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_COMMENTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_EMAIL_COMMENT_NOT_POSTED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'PM_WORK_ITEM_COMMENTED';
