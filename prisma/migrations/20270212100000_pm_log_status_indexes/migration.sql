-- Islestone module A41a: two partial indexes on the log of rule executions,
-- `PmAutomationExecution`, in the `pm` schema, for the watchdog that looks every
-- quarter of an hour for what was never claimed and for what runs too long.
--
-- Row-level security applies a table's policy before any operator that is not
-- LEAKPROOF, and equality on an enum is not. So the index that names `status`
-- second (`PmAutomationExecution_tenantId_status_startedAt_idx`) is never
-- searched on it, and each look walked every execution the workspace keeps: on
-- the seeded workspace of 10,000 items and 100,000 executions, 12,271 pages to
-- find that nothing waits. A partial index states the status in its predicate,
-- as `WebhookDelivery_due` and `WebhookDelivery_sending` do (migration
-- 20270122140000); the statement must write the status as a literal to use it
-- (`AutomationExecutionRepository.runningSince` and `pendingSince`).
--
-- Index only: no row changes, and the previous release reads and writes as before.

CREATE INDEX "PmAutomationExecution_pending" ON "pm"."PmAutomationExecution"("tenantId", "createdAt") WHERE "status" = 'PENDING';
CREATE INDEX "PmAutomationExecution_running" ON "pm"."PmAutomationExecution"("tenantId", "startedAt") WHERE "status" = 'RUNNING';
