-- Islestone module A35b: the automation run ledger (module map, decision 811;
-- Islestone's migration 20270120120500_automations, its sub-phase 5.1a, same
-- licensor; its ADR 0019 and owner decisions 621 to 623, 626 and 628), in the
-- `pm` schema.
--
-- 1) Prisma's DDL: two enums and four tables. PmAutomationExecution is one
--    attempt to run one rule for one event; AutomationCreatedWorkItem the items
--    a rule made; TenantAutomationSettings and TenantAutomationUsage the hourly
--    limits and what was counted against them.
-- 2) What Prisma cannot declare: the CHECKs (a refusal's closed code, a
--    cascade whole or absent, the limits' ranges, a finished execution's end).
-- 3) Grants and row-level security with the module-visibility policy. The
--    ledger, its items and the counts are purged; the settings row is kept.
--
-- The previous release reads none of the four. Each construct has a test
-- (tests/integration/pm-automation-engine.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."PmAutomationExecutionStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "pm"."AutomationExecutionCause" AS ENUM ('EVENT', 'NEXT_RULE', 'MANUAL');

-- CreateTable
CREATE TABLE "pm"."PmAutomationExecution" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleVersion" INTEGER NOT NULL,
    "triggerEvent" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "rootExecutionId" TEXT,
    "sourceExecutionId" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "triggeredBy" "pm"."AutomationExecutionCause" NOT NULL,
    "triggeredByUserId" TEXT,
    "status" "pm"."PmAutomationExecutionStatus" NOT NULL DEFAULT 'PENDING',
    "failureReason" TEXT,
    "failureDetail" TEXT,
    "outcomeJson" JSONB,
    "payloadJson" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmAutomationExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."AutomationCreatedWorkItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationCreatedWorkItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."TenantAutomationSettings" (
    "tenantId" TEXT NOT NULL,
    "workspaceHourlyLimit" INTEGER NOT NULL DEFAULT 5000,
    "ruleHourlyLimit" INTEGER NOT NULL DEFAULT 500,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantAutomationSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "pm"."TenantAutomationUsage" (
    "tenantId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "hourStart" TIMESTAMP(3) NOT NULL,
    "executionCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TenantAutomationUsage_pkey" PRIMARY KEY ("tenantId","scope","hourStart")
);

-- CreateIndex
CREATE INDEX "PmAutomationExecution_tenantId_createdAt_idx" ON "pm"."PmAutomationExecution"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "PmAutomationExecution_tenantId_ruleId_createdAt_idx" ON "pm"."PmAutomationExecution"("tenantId", "ruleId", "createdAt");

-- CreateIndex
CREATE INDEX "PmAutomationExecution_tenantId_rootExecutionId_ruleId_entit_idx" ON "pm"."PmAutomationExecution"("tenantId", "rootExecutionId", "ruleId", "entityId");

-- CreateIndex
CREATE INDEX "PmAutomationExecution_tenantId_status_startedAt_idx" ON "pm"."PmAutomationExecution"("tenantId", "status", "startedAt");

-- CreateIndex
CREATE INDEX "PmAutomationExecution_ruleId_tenantId_idx" ON "pm"."PmAutomationExecution"("ruleId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmAutomationExecution_tenantId_idempotencyKey_key" ON "pm"."PmAutomationExecution"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AutomationCreatedWorkItem_tenantId_ruleId_sourceEntityId_idx" ON "pm"."AutomationCreatedWorkItem"("tenantId", "ruleId", "sourceEntityId");

-- CreateIndex
CREATE INDEX "AutomationCreatedWorkItem_ruleId_tenantId_idx" ON "pm"."AutomationCreatedWorkItem"("ruleId", "tenantId");

-- CreateIndex
CREATE INDEX "AutomationCreatedWorkItem_workItemId_tenantId_idx" ON "pm"."AutomationCreatedWorkItem"("workItemId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_ruleId_tenantId_fkey" FOREIGN KEY ("ruleId", "tenantId") REFERENCES "pm"."PmAutomationRule"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AutomationCreatedWorkItem" ADD CONSTRAINT "AutomationCreatedWorkItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AutomationCreatedWorkItem" ADD CONSTRAINT "AutomationCreatedWorkItem_ruleId_tenantId_fkey" FOREIGN KEY ("ruleId", "tenantId") REFERENCES "pm"."PmAutomationRule"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AutomationCreatedWorkItem" ADD CONSTRAINT "AutomationCreatedWorkItem_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TenantAutomationSettings" ADD CONSTRAINT "TenantAutomationSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TenantAutomationUsage" ADD CONSTRAINT "TenantAutomationUsage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
-- One past the deepest a rule may run at (5), so the refusal is recorded.
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_cascade_whole" CHECK (
    ("rootExecutionId" IS NULL AND "sourceExecutionId" IS NULL AND "depth" = 0)
    OR ("rootExecutionId" IS NOT NULL AND "sourceExecutionId" IS NOT NULL AND "depth" BETWEEN 1 AND 6)
);
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_trigger_event_shape" CHECK ("triggerEvent" ~ '^[A-Z][A-Z_]{1,63}$');
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_failure_code" CHECK ("failureReason" IS NULL OR "failureReason" ~ '^[A-Z][A-Z_]{1,63}$');
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_failure_detail_length" CHECK ("failureDetail" IS NULL OR char_length("failureDetail") <= 500);
-- An execution that did not do its work says why; one that did names no reason.
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_stop_says_why" CHECK (
    ("failureReason" IS NOT NULL) = ("status" IN ('FAILED', 'SKIPPED', 'CANCELLED', 'TIMED_OUT'))
);
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_finished_has_end" CHECK (
    ("finishedAt" IS NULL) = ("status" IN ('PENDING', 'RUNNING'))
);
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_payload_object" CHECK (jsonb_typeof("payloadJson") = 'object');
ALTER TABLE "pm"."PmAutomationExecution" ADD CONSTRAINT "PmAutomationExecution_manual_names_person" CHECK (("triggeredBy" = 'MANUAL') = ("triggeredByUserId" IS NOT NULL));
ALTER TABLE "pm"."TenantAutomationSettings" ADD CONSTRAINT "TenantAutomationSettings_workspace_limit_range" CHECK ("workspaceHourlyLimit" BETWEEN 1 AND 5000);
ALTER TABLE "pm"."TenantAutomationSettings" ADD CONSTRAINT "TenantAutomationSettings_rule_limit_range" CHECK ("ruleHourlyLimit" BETWEEN 1 AND 500);
ALTER TABLE "pm"."TenantAutomationSettings" ADD CONSTRAINT "TenantAutomationSettings_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."TenantAutomationUsage" ADD CONSTRAINT "TenantAutomationUsage_scope_shape" CHECK ("scope" = 'workspace' OR "scope" ~ '^rule:[a-z0-9]{1,64}$');
ALTER TABLE "pm"."TenantAutomationUsage" ADD CONSTRAINT "TenantAutomationUsage_count_nonnegative" CHECK ("executionCount" >= 0);

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."PmAutomationExecution" TO app_user;
        GRANT SELECT, INSERT, DELETE ON "pm"."AutomationCreatedWorkItem" TO app_user;
        REVOKE UPDATE, TRUNCATE ON "pm"."AutomationCreatedWorkItem" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantAutomationSettings" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."TenantAutomationSettings" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."TenantAutomationUsage" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['PmAutomationExecution', 'AutomationCreatedWorkItem', 'TenantAutomationSettings', 'TenantAutomationUsage']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
