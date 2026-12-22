-- Islestone module A39a: the two bells of an import's end (Islestone's sub-phase
-- 5.5a, its owner decision 734, same licensor), each with the module's `PM_`
-- prefix (owner decision 812). Bell only, so `EmailNotificationType` gets none.
--
-- Their one writer sits behind `PM_IMPORTS`, which no deployment has opened, so no
-- row carries a value before every container knows it.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so
-- the values outlive a rollback of the application; nothing writes them.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_IMPORT_COMPLETED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PM_IMPORT_FAILED';
