-- Islestone module A35a: automation rules and the events they wait for (module
-- map, decision 811; Islestone's migration 20270120120500_automations, its
-- sub-phase 5.1a, same licensor; its ADR 0019 and owner decisions 612 to 634),
-- in the `pm` schema. The module's own tables, beside Platform's
-- `AutomationRule`, which is not touched.
--
-- 1) Prisma's DDL: three enums, PmAutomationRule and AutomationEvent. The Next
--    and Otherwise keys null their OWN column only (written by hand: Prisma
--    would null the workspace too).
-- 2) What Prisma cannot declare: the CHECKs (the configuration held to a
--    ciphertext shape, a hold's time and reason together, the ranges, an
--    event's cascade whole or absent).
-- 3) Grants and row-level security with the module-visibility policy. A rule is
--    archived, never deleted, by a request; an event is deleted once handled.
--
-- The previous release reads neither table. Each construct has a test
-- (tests/integration/pm-automation-events.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."PmAutomationRuleStatus" AS ENUM ('DRAFT', 'ENABLED', 'DISABLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "pm"."AutomationRuleHold" AS ENUM ('REPEATED_FAILURES', 'PROJECT_ARCHIVED', 'SETTING_GONE');

-- CreateEnum
CREATE TYPE "pm"."PmAutomationActionType" AS ENUM ('NOTIFY', 'CREATE_WORK_ITEM', 'SET_FIELD', 'ASSIGN', 'ADD_COMMENT');

-- CreateTable
CREATE TABLE "pm"."PmAutomationRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "pm"."PmAutomationRuleStatus" NOT NULL DEFAULT 'DRAFT',
    "heldAt" TIMESTAMP(3),
    "holdReason" "pm"."AutomationRuleHold",
    "triggerEvent" TEXT NOT NULL,
    "triggerFilterJson" JSONB,
    "conditionJson" JSONB,
    "actionType" "pm"."PmAutomationActionType" NOT NULL,
    "actionConfigJson" TEXT NOT NULL,
    "nextRuleId" TEXT,
    "elseRuleId" TEXT,
    "nextRuleDelayMinutes" INTEGER NOT NULL DEFAULT 0,
    "timeoutMinutes" INTEGER,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "lastExecutedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PmAutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."AutomationEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "projectId" TEXT,
    "stableKey" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorType" TEXT NOT NULL,
    "dataJson" JSONB NOT NULL,
    "rootExecutionId" TEXT,
    "sourceExecutionId" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "gaveUpAt" TIMESTAMP(3),
    "failureReason" TEXT,

    CONSTRAINT "AutomationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PmAutomationRule_tenantId_triggerEvent_status_idx" ON "pm"."PmAutomationRule"("tenantId", "triggerEvent", "status");

-- CreateIndex
CREATE INDEX "PmAutomationRule_tenantId_projectId_idx" ON "pm"."PmAutomationRule"("tenantId", "projectId");

-- CreateIndex
CREATE INDEX "PmAutomationRule_nextRuleId_tenantId_idx" ON "pm"."PmAutomationRule"("nextRuleId", "tenantId");

-- CreateIndex
CREATE INDEX "PmAutomationRule_elseRuleId_tenantId_idx" ON "pm"."PmAutomationRule"("elseRuleId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmAutomationRule_id_tenantId_key" ON "pm"."PmAutomationRule"("id", "tenantId");

-- CreateIndex
CREATE INDEX "AutomationEvent_tenantId_gaveUpAt_createdAt_idx" ON "pm"."AutomationEvent"("tenantId", "gaveUpAt", "createdAt");

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_nextRuleId_tenantId_fkey" FOREIGN KEY ("nextRuleId", "tenantId") REFERENCES "pm"."PmAutomationRule"("id", "tenantId") ON DELETE SET NULL ("nextRuleId") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_elseRuleId_tenantId_fkey" FOREIGN KEY ("elseRuleId", "tenantId") REFERENCES "pm"."PmAutomationRule"("id", "tenantId") ON DELETE SET NULL ("elseRuleId") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_name_length" CHECK (char_length("name") BETWEEN 1 AND 120);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_description_length" CHECK ("description" IS NULL OR char_length("description") <= 1000);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_trigger_event_shape" CHECK ("triggerEvent" ~ '^[A-Z][A-Z_]{1,63}$');
-- A comment's text and a notice's words live in the configuration: only ever
-- stored as the encryption extension's envelope.
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_config_ciphertext" CHECK ("actionConfigJson" ~ '^v[12]:');
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_hold_both_or_neither" CHECK (("heldAt" IS NULL) = ("holdReason" IS NULL));
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_next_delay_range" CHECK ("nextRuleDelayMinutes" BETWEEN 0 AND 10080);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_timeout_range" CHECK ("timeoutMinutes" IS NULL OR "timeoutMinutes" BETWEEN 1 AND 1440);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_failures_nonnegative" CHECK ("consecutiveFailures" >= 0);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_not_own_next" CHECK ("nextRuleId" IS NULL OR "nextRuleId" <> "id");
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_not_own_else" CHECK ("elseRuleId" IS NULL OR "elseRuleId" <> "id");
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_archived_is_deleted" CHECK (("status" = 'ARCHIVED') = ("deletedAt" IS NOT NULL));

ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_event_shape" CHECK ("event" ~ '^[A-Z][A-Z_]{1,63}$');
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_stable_key_length" CHECK (char_length("stableKey") BETWEEN 1 AND 300);
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_data_object" CHECK (jsonb_typeof("dataJson") = 'object');
-- The cascade: all of it when a rule made the change, none when a person did.
-- One past the deepest a rule may run at (5), so the refusal is recorded.
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_cascade_whole" CHECK (
    ("rootExecutionId" IS NULL AND "sourceExecutionId" IS NULL AND "depth" = 0)
    OR ("rootExecutionId" IS NOT NULL AND "sourceExecutionId" IS NOT NULL AND "depth" BETWEEN 1 AND 6)
);
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_attempts_range" CHECK ("attempts" BETWEEN 0 AND 100);
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_gave_up_says_why" CHECK (("gaveUpAt" IS NULL) = ("failureReason" IS NULL));
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_failure_code" CHECK ("failureReason" IS NULL OR "failureReason" ~ '^[A-Z][A-Z_]{1,63}$');

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."PmAutomationRule" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."PmAutomationRule" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."AutomationEvent" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['PmAutomationRule', 'AutomationEvent']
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
