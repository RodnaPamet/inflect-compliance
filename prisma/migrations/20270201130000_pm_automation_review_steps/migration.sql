-- Islestone module A36b: which review rounds a rule added a step to (module map;
-- Islestone's migration 20270124120400_automation_schedules, its sub-phase 5.1d, same
-- licensor; its owner decision 627), in the `pm` schema.
--
-- 1) Prisma's DDL: AutomationReviewStepAddition, one row a rule and round.
-- 2) Grants and row-level security with the module-visibility policy. A request
--    writes a row and never changes or deletes one: a person who removes the step
--    does not get it again from the same rule in the same round. The rows go with
--    the rule and with the round, by the owner's cascades.
--
-- The previous release does not read the table. Each construct has a test
-- (tests/integration/pm-automation-actions.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."AutomationReviewStepAddition" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationReviewStepAddition_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationReviewStepAddition_ruleId_tenantId_idx" ON "pm"."AutomationReviewStepAddition"("ruleId", "tenantId");

-- CreateIndex
CREATE INDEX "AutomationReviewStepAddition_roundId_workItemId_tenantId_idx" ON "pm"."AutomationReviewStepAddition"("roundId", "workItemId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationReviewStepAddition_tenantId_ruleId_roundId_key" ON "pm"."AutomationReviewStepAddition"("tenantId", "ruleId", "roundId");

-- AddForeignKey
ALTER TABLE "pm"."AutomationReviewStepAddition" ADD CONSTRAINT "AutomationReviewStepAddition_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AutomationReviewStepAddition" ADD CONSTRAINT "AutomationReviewStepAddition_ruleId_tenantId_fkey" FOREIGN KEY ("ruleId", "tenantId") REFERENCES "pm"."PmAutomationRule"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AutomationReviewStepAddition" ADD CONSTRAINT "AutomationReviewStepAddition_roundId_workItemId_tenantId_fkey" FOREIGN KEY ("roundId", "workItemId", "tenantId") REFERENCES "pm"."WorkItemReviewRound"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "pm"."AutomationReviewStepAddition" TO app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON "pm"."AutomationReviewStepAddition" FROM app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."AutomationReviewStepAddition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."AutomationReviewStepAddition" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."AutomationReviewStepAddition";
CREATE POLICY tenant_isolation ON "pm"."AutomationReviewStepAddition" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."AutomationReviewStepAddition";
CREATE POLICY tenant_isolation_insert ON "pm"."AutomationReviewStepAddition" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."AutomationReviewStepAddition";
CREATE POLICY superuser_bypass ON "pm"."AutomationReviewStepAddition" USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."AutomationReviewStepAddition";
CREATE POLICY module_visibility ON "pm"."AutomationReviewStepAddition" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
