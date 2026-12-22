-- Islestone module A36a: what started an automation execution, besides an event, a
-- rule it follows and a person (Islestone's sub-phase 5.1d, same licensor; its owner
-- decision 620): a date the nightly sweep found, or a recurring rule's own schedule.
--
-- A Prisma client meeting a stored value it was not generated with fails the whole
-- read. No row can hold one of these before every reader knows it: no rule on a
-- schedule can be saved before the release that comes with this migration, and none
-- runs before that release's sweeps.
--
-- In a migration of its own, each `IF NOT EXISTS`, so a re-run after a partial
-- failure survives (`tests/guardrails/migration-enum-isolation.test.ts`).
--
-- Rollback: PostgreSQL cannot drop an enum value without recreating the type, so the
-- values outlive a rollback of the application. Before one, turn off the rules on a
-- schedule and delete their executions
-- (`DELETE FROM "pm"."PmAutomationExecution" WHERE "triggeredBy"::text IN ('SCHEDULE', 'RECURRING')`).
ALTER TYPE "pm"."AutomationExecutionCause" ADD VALUE IF NOT EXISTS 'SCHEDULE';
ALTER TYPE "pm"."AutomationExecutionCause" ADD VALUE IF NOT EXISTS 'RECURRING';
