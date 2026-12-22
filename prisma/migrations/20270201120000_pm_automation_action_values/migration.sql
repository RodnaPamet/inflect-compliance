-- Islestone module A36b: two more things an automation rule does (Islestone's
-- sub-phase 5.1d, same licensor): "Add review step" (its owner decision 627) and
-- "Call webhook" (its owner decision 659).
--
-- A Prisma client meeting a stored value it was not generated with fails the whole
-- read. No row can hold one of these before every reader knows it: a rule naming one
-- is refused by every release before the one that comes with this migration.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so the
-- values outlive a rollback of the application. Before one, give the rules that hold
-- them another action, an archived one included.
ALTER TYPE "pm"."PmAutomationActionType" ADD VALUE IF NOT EXISTS 'ADD_REVIEW_STEP';
ALTER TYPE "pm"."PmAutomationActionType" ADD VALUE IF NOT EXISTS 'WEBHOOK';
