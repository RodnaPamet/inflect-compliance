-- Inflect Business P11.3a: CRM's automation rules on the Platform backbone.
--
-- A CRM rule IS an AutomationRule whose new "sourceModule" is CRM. It fires
-- through the one automation backbone (the event dispatcher and the executor),
-- never a second rules engine. The column is set at creation and frozen; a
-- module rule's trigger, action and chain columns are frozen too, so the
-- generic rule surface can neither re-point nor re-chain one, and no legacy
-- rule may chain into one. A RESTRICTIVE row policy hides a module's rules,
-- and their executions, from a transaction that does not hold the module, as
-- the task engine's does for tasks.
--
-- CRM keeps the rest in three tables of its own: the rule's configuration
-- revisions, the runs of its sweep, and one firing per rule, deal and idle
-- period (unique), which is what makes one idle period create one follow-up.
--
-- Additive: one nullable column (NULL for every existing rule, which keeps
-- reading as it does), three CHECKs and triggers that only judge a module's
-- rows, and three new tables read and written by CRM alone (no workspace in
-- production holds CRM).

-- AlterTable
ALTER TABLE "AutomationRule" ADD COLUMN "sourceModule" "GrantedModule";

-- CreateIndex
CREATE INDEX "AutomationRule_tenantId_sourceModule_status_idx" ON "AutomationRule"("tenantId", "sourceModule", "status");

-- CreateTable
CREATE TABLE "CrmAutomationRuleRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "automationRuleId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "ruleKind" TEXT NOT NULL,
    "idleDays" INTEGER NOT NULL,
    "cooldownDays" INTEGER NOT NULL,
    "dailyLimit" INTEGER NOT NULL,
    "pipelineId" TEXT,
    "taskTitle" TEXT NOT NULL,
    "taskDueInDays" INTEGER NOT NULL,
    "configHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAutomationRuleRevision_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "CrmAutomationRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "automationRuleId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "dealsConsidered" INTEGER NOT NULL DEFAULT 0,
    "eventsEmitted" INTEGER NOT NULL DEFAULT 0,
    "heldByLimit" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAutomationRun_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "CrmAutomationFiring" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "automationRuleId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "idleSince" TIMESTAMP(3) NOT NULL,
    "executionId" TEXT,
    "createdTaskId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAutomationFiring_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmAutomationRuleRevision_tenantId_pipelineId_idx" ON "CrmAutomationRuleRevision"("tenantId", "pipelineId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAutomationRuleRevision_tenantId_id_key" ON "CrmAutomationRuleRevision"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAutomationRuleRevision_tenantId_automationRuleId_revisio_key" ON "CrmAutomationRuleRevision"("tenantId", "automationRuleId", "revision");

-- CreateIndex
CREATE INDEX "CrmAutomationRun_tenantId_automationRuleId_startedAt_idx" ON "CrmAutomationRun"("tenantId", "automationRuleId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAutomationRun_tenantId_id_key" ON "CrmAutomationRun"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmAutomationFiring_tenantId_automationRuleId_createdAt_idx" ON "CrmAutomationFiring"("tenantId", "automationRuleId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAutomationFiring_tenantId_revisionId_idx" ON "CrmAutomationFiring"("tenantId", "revisionId");

-- CreateIndex
CREATE INDEX "CrmAutomationFiring_tenantId_dealId_idx" ON "CrmAutomationFiring"("tenantId", "dealId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAutomationFiring_tenantId_id_key" ON "CrmAutomationFiring"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAutomationFiring_tenantId_automationRuleId_dealId_idleSi_key" ON "CrmAutomationFiring"("tenantId", "automationRuleId", "dealId", "idleSince");

-- AddForeignKey
ALTER TABLE "CrmAutomationRuleRevision" ADD CONSTRAINT "CrmAutomationRuleRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationRuleRevision" ADD CONSTRAINT "CrmAutomationRuleRevision_automationRuleId_tenantId_fkey" FOREIGN KEY ("automationRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationRuleRevision" ADD CONSTRAINT "CrmAutomationRuleRevision_tenantId_pipelineId_fkey" FOREIGN KEY ("tenantId", "pipelineId") REFERENCES "CrmPipeline"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationRun" ADD CONSTRAINT "CrmAutomationRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationRun" ADD CONSTRAINT "CrmAutomationRun_automationRuleId_tenantId_fkey" FOREIGN KEY ("automationRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationFiring" ADD CONSTRAINT "CrmAutomationFiring_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationFiring" ADD CONSTRAINT "CrmAutomationFiring_automationRuleId_tenantId_fkey" FOREIGN KEY ("automationRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationFiring" ADD CONSTRAINT "CrmAutomationFiring_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmAutomationRuleRevision"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAutomationFiring" ADD CONSTRAINT "CrmAutomationFiring_tenantId_dealId_fkey" FOREIGN KEY ("tenantId", "dealId") REFERENCES "CrmDeal"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── A module's rule: its shape, its frozen columns, no chain into it ──────
-- A module's rule carries no chain, schedule, SLA watchdog, filter or webhook
-- secret: its behaviour is its module's configuration, never the generic
-- builder's columns. JSON columns may hold SQL NULL or JSON null.
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_module_rule_shape" CHECK (
    "sourceModule" IS NULL OR (
        "nextRuleId" IS NULL AND "elseRuleId" IS NULL AND "nextRuleDelay" IS NULL
        AND "subFlowGroupId" IS NULL AND "slaWindowMinutes" IS NULL AND "slaBreachActionType" IS NULL
        AND "webhookSecretEncrypted" IS NULL
        AND ("triggerFilterJson" IS NULL OR "triggerFilterJson" = 'null'::jsonb)
        AND ("scheduleConfigJson" IS NULL OR "scheduleConfigJson" = 'null'::jsonb)
        AND ("slaBreachConfigJson" IS NULL OR "slaBreachConfigJson" = 'null'::jsonb)
    )
);

-- SECURITY DEFINER: the chain check must see a module's rule even from a
-- transaction whose row policy hides it, or a legacy rule could chain into
-- one it cannot see.
CREATE OR REPLACE FUNCTION automation_rule_module_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."sourceModule" IS DISTINCT FROM OLD."sourceModule" THEN
            RAISE EXCEPTION 'AUTOMATION_RULE_SOURCE_MODULE_FROZEN: a rule''s module is set when it is created and never changed';
        END IF;
        IF OLD."sourceModule" IS NOT NULL AND (
            NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
            OR NEW."triggerEvent" IS DISTINCT FROM OLD."triggerEvent"
            OR NEW."actionType" IS DISTINCT FROM OLD."actionType"
            OR NEW."actionConfigJson" IS DISTINCT FROM OLD."actionConfigJson"
            OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
        ) THEN
            RAISE EXCEPTION 'AUTOMATION_MODULE_RULE_CONFIG_FROZEN: a module''s rule keeps its trigger, action and author; its module changes it by a new revision of its own';
        END IF;
    END IF;
    IF (NEW."nextRuleId" IS NOT NULL OR NEW."elseRuleId" IS NOT NULL) AND EXISTS (
        SELECT 1 FROM "AutomationRule" r
         WHERE r."tenantId" = NEW."tenantId"
           AND r."id" IN (NEW."nextRuleId", NEW."elseRuleId")
           AND r."sourceModule" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'AUTOMATION_RULE_CHAINS_TO_MODULE_RULE: no rule chains into a module''s rule';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS automation_rule_module_guard ON "AutomationRule";
CREATE TRIGGER automation_rule_module_guard
    BEFORE INSERT OR UPDATE ON "AutomationRule"
    FOR EACH ROW EXECUTE FUNCTION automation_rule_module_guard();

-- ─── A module's rules and executions follow the module ────────────────────
-- As the task engine's `module_visibility` (20261213150000): a rule of a
-- module is visible to, and writable by, an app_user transaction only while
-- it binds that module in app.held_modules; a legacy rule (NULL) always. An
-- execution is visible exactly when its rule is.
DROP POLICY IF EXISTS module_visibility ON "AutomationRule";
CREATE POLICY module_visibility ON "AutomationRule" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

DROP POLICY IF EXISTS module_visibility ON "AutomationExecution";
CREATE POLICY module_visibility ON "AutomationExecution" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user'
           OR EXISTS (SELECT 1 FROM "AutomationRule" r WHERE r."id" = "ruleId"))
    WITH CHECK (current_setting('role') != 'app_user'
           OR EXISTS (SELECT 1 FROM "AutomationRule" r WHERE r."id" = "ruleId"));

-- ─── CRM's tables ──────────────────────────────────────────────────────────
ALTER TABLE "CrmAutomationRuleRevision" ADD CONSTRAINT "CrmAutomationRuleRevision_shape" CHECK (
    "ruleKind" = 'IDLE_DEAL_FOLLOW_UP'
    AND "revision" >= 1
    AND "idleDays" BETWEEN 1 AND 90
    AND "cooldownDays" BETWEEN 0 AND 90
    AND "dailyLimit" BETWEEN 1 AND 500
    AND "taskDueInDays" BETWEEN 0 AND 30
    AND char_length("taskTitle") BETWEEN 1 AND 200
    AND "configHash" ~ '^[0-9a-f]{64}$'
);

ALTER TABLE "CrmAutomationRun" ADD CONSTRAINT "CrmAutomationRun_shape" CHECK (
    "outcome" IN ('SWEPT', 'PAUSED', 'AUTHOR_NOT_AUTHORISED', 'BRAKE')
    AND "revision" >= 1
    AND "dealsConsidered" >= 0 AND "eventsEmitted" >= 0 AND "heldByLimit" >= 0
    AND "eventsEmitted" + "heldByLimit" <= "dealsConsidered"
    AND "finishedAt" >= "startedAt"
);

-- A revision and a run belong to a CRM rule; a revision follows the one before
-- it; a firing names a revision of its own rule.
CREATE OR REPLACE FUNCTION crm_automation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    rule_module text;
    latest int;
    revision_rule text;
BEGIN
    SELECT "sourceModule"::text INTO rule_module
      FROM "AutomationRule" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."automationRuleId";
    IF rule_module IS DISTINCT FROM 'CRM' THEN
        RAISE EXCEPTION 'CRM_AUTOMATION_RULE_NOT_CRM: % names a rule that is not CRM''s', TG_TABLE_NAME;
    END IF;
    IF TG_TABLE_NAME = 'CrmAutomationRuleRevision' THEN
        SELECT max("revision") INTO latest FROM "CrmAutomationRuleRevision"
         WHERE "tenantId" = NEW."tenantId" AND "automationRuleId" = NEW."automationRuleId";
        IF NEW."revision" IS DISTINCT FROM coalesce(latest, 0) + 1 THEN
            RAISE EXCEPTION 'CRM_AUTOMATION_REVISION_ORDER: a revision follows the one before it';
        END IF;
    ELSIF TG_TABLE_NAME = 'CrmAutomationFiring' THEN
        SELECT "automationRuleId" INTO revision_rule FROM "CrmAutomationRuleRevision"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
        IF revision_rule IS DISTINCT FROM NEW."automationRuleId" THEN
            RAISE EXCEPTION 'CRM_AUTOMATION_FIRING_REVISION: a firing names a revision of its own rule';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmAutomationRuleRevision', 'CrmAutomationRun', 'CrmAutomationFiring'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS crm_automation_guard ON %I', t);
        EXECUTE format('CREATE TRIGGER crm_automation_guard BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION crm_automation_guard()', t);
        EXECUTE format('DROP TRIGGER IF EXISTS crm_automation_written_once ON %I', t);
        EXECUTE format('CREATE TRIGGER crm_automation_written_once BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION crm_written_once()', t);
    END LOOP;
END
$$;

-- Written once, and none is deleted by the application. A tenant purge, run
-- by the owning role in foreign-key order, removes them with the workspace.
DO $$
DECLARE
    t text;
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        FOREACH t IN ARRAY ARRAY['CrmAutomationRuleRevision', 'CrmAutomationRun', 'CrmAutomationFiring'] LOOP
            EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
            EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM app_user', t);
        END LOOP;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on the order tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmAutomationRuleRevision', 'CrmAutomationRun', 'CrmAutomationFiring'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
