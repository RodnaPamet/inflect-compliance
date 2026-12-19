-- Inflect Business P11.3b: an organization's CRM rule templates.
--
-- A template is a configuration package an organization's administrators
-- write: a rule's name, its numbers and its follow-up's title, by numbered
-- versions written once. It names no record, person, pipeline or credential,
-- so it means the same in every workspace. Each workspace applies a template
-- to itself, in its own context, and can roll the application back; an
-- application is that workspace's own record, written once, under tenant
-- isolation and CRM's RESTRICTIVE module policy.
--
-- Additive: three new tables read and written by CRM alone (no workspace in
-- production holds CRM), and one value on the organization audit's action
-- type, which only the new writer writes.

ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_CRM_RULE_TEMPLATE_CHANGED';

-- CreateTable
CREATE TABLE "CrmRuleTemplate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "latestVersion" INTEGER NOT NULL DEFAULT 1,
    "createCommandId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmRuleTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmRuleTemplateVersion" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "ruleKind" TEXT NOT NULL,
    "ruleLabel" TEXT NOT NULL,
    "idleDays" INTEGER NOT NULL,
    "cooldownDays" INTEGER NOT NULL,
    "dailyLimit" INTEGER NOT NULL,
    "taskTitle" TEXT NOT NULL,
    "taskDueInDays" INTEGER NOT NULL,
    "valuesHash" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmRuleTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmRuleTemplateApplication" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "automationRuleId" TEXT NOT NULL,
    "fromRuleRevision" INTEGER,
    "toRuleRevision" INTEGER NOT NULL,
    "baselineJson" JSONB,
    "previousApplicationId" TEXT,
    "undoesApplicationId" TEXT,
    "changedJson" JSONB NOT NULL,
    "keptLocalJson" JSONB NOT NULL,
    "commandId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmRuleTemplateApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmRuleTemplate_organizationId_status_idx" ON "CrmRuleTemplate"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplate_organizationId_id_key" ON "CrmRuleTemplate"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplate_organizationId_createCommandId_key" ON "CrmRuleTemplate"("organizationId", "createCommandId");

-- CreateIndex
CREATE INDEX "CrmRuleTemplateVersion_organizationId_templateId_idx" ON "CrmRuleTemplateVersion"("organizationId", "templateId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplateVersion_templateId_version_key" ON "CrmRuleTemplateVersion"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplateVersion_templateId_commandId_key" ON "CrmRuleTemplateVersion"("templateId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplateApplication_tenantId_templateId_sequence_key" ON "CrmRuleTemplateApplication"("tenantId", "templateId", "sequence");

-- CreateIndex
CREATE INDEX "CrmRuleTemplateApplication_tenantId_automationRuleId_idx" ON "CrmRuleTemplateApplication"("tenantId", "automationRuleId");

-- CreateIndex
CREATE INDEX "CrmRuleTemplateApplication_templateId_templateVersion_idx" ON "CrmRuleTemplateApplication"("templateId", "templateVersion");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplateApplication_tenantId_id_key" ON "CrmRuleTemplateApplication"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRuleTemplateApplication_tenantId_commandId_key" ON "CrmRuleTemplateApplication"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmRuleTemplate" ADD CONSTRAINT "CrmRuleTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRuleTemplateVersion" ADD CONSTRAINT "CrmRuleTemplateVersion_organizationId_templateId_fkey" FOREIGN KEY ("organizationId", "templateId") REFERENCES "CrmRuleTemplate"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRuleTemplateApplication" ADD CONSTRAINT "CrmRuleTemplateApplication_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRuleTemplateApplication" ADD CONSTRAINT "CrmRuleTemplateApplication_automationRuleId_tenantId_fkey" FOREIGN KEY ("automationRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRuleTemplateApplication" ADD CONSTRAINT "CrmRuleTemplateApplication_templateId_templateVersion_fkey" FOREIGN KEY ("templateId", "templateVersion") REFERENCES "CrmRuleTemplateVersion"("templateId", "version") ON DELETE CASCADE ON UPDATE CASCADE;

-- One live template per name in an organization (a retired one keeps its name
-- until it is restored, and then must be told apart).
CREATE UNIQUE INDEX "CrmRuleTemplate_active_label_key"
    ON "CrmRuleTemplate"("organizationId", lower("label")) WHERE "status" = 'ACTIVE';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "CrmRuleTemplate" ADD CONSTRAINT "CrmRuleTemplate_shape" CHECK (
    "status" IN ('ACTIVE', 'RETIRED')
    AND char_length("label") BETWEEN 1 AND 80
    AND "latestVersion" BETWEEN 1 AND 100
    AND char_length("createCommandId") BETWEEN 8 AND 200
);

ALTER TABLE "CrmRuleTemplateVersion" ADD CONSTRAINT "CrmRuleTemplateVersion_shape" CHECK (
    "ruleKind" = 'IDLE_DEAL_FOLLOW_UP'
    AND "version" BETWEEN 1 AND 100
    AND char_length("ruleLabel") BETWEEN 1 AND 80
    AND "idleDays" BETWEEN 1 AND 90
    AND "cooldownDays" BETWEEN 0 AND 90
    AND "dailyLimit" BETWEEN 1 AND 500
    AND "taskDueInDays" BETWEEN 0 AND 30
    AND char_length("taskTitle") BETWEEN 1 AND 200
    AND "valuesHash" ~ '^[0-9a-f]{64}$'
    AND char_length("commandId") BETWEEN 8 AND 200
);

-- An application of a version carries the baseline the next merge reads; a
-- rollback names what it undid; only the end of a link (ARCHIVED, UNLINKED)
-- carries no baseline, and only a rollback ends one.
ALTER TABLE "CrmRuleTemplateApplication" ADD CONSTRAINT "CrmRuleTemplateApplication_shape" CHECK (
    "kind" IN ('APPLY', 'ROLLBACK')
    AND "outcome" IN ('CREATED', 'UPDATED', 'UNCHANGED', 'REVERTED', 'ARCHIVED', 'UNLINKED')
    AND ("kind" = 'APPLY') = ("outcome" IN ('CREATED', 'UPDATED', 'UNCHANGED'))
    AND ("kind" = 'ROLLBACK') = ("undoesApplicationId" IS NOT NULL)
    AND ("baselineJson" IS NULL) = ("outcome" IN ('ARCHIVED', 'UNLINKED'))
    AND ("outcome" = 'CREATED') = ("fromRuleRevision" IS NULL)
    AND "sequence" >= 1
    AND "toRuleRevision" >= 1
    AND ("fromRuleRevision" IS NULL OR "toRuleRevision" >= "fromRuleRevision")
    AND jsonb_typeof("changedJson") = 'array'
    AND jsonb_typeof("keptLocalJson") = 'array'
    AND char_length("commandId") BETWEEN 8 AND 200
);

-- ─── Triggers ──────────────────────────────────────────────────────────────
-- A template moves its status, its newest version (by one) and its editor;
-- nothing else of it changes, and its versions follow one by one.
CREATE OR REPLACE FUNCTION crm_rule_template_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
       OR NEW."label" IS DISTINCT FROM OLD."label"
       OR NEW."createCommandId" IS DISTINCT FROM OLD."createCommandId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_FROZEN: a template keeps its organization, name and maker';
    END IF;
    IF NEW."latestVersion" <> OLD."latestVersion" AND NEW."latestVersion" <> OLD."latestVersion" + 1 THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_VERSION_ORDER: a template moves to its next version only';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS crm_rule_template_guard ON "CrmRuleTemplate";
CREATE TRIGGER crm_rule_template_guard BEFORE UPDATE ON "CrmRuleTemplate"
    FOR EACH ROW EXECUTE FUNCTION crm_rule_template_guard();

-- A version is the template's next one, and is written once.
CREATE OR REPLACE FUNCTION crm_rule_template_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    latest int;
BEGIN
    SELECT max("version") INTO latest FROM "CrmRuleTemplateVersion" WHERE "templateId" = NEW."templateId";
    IF NEW."version" IS DISTINCT FROM coalesce(latest, 0) + 1 THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_VERSION_ORDER: a version follows the one before it';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS crm_rule_template_version_guard ON "CrmRuleTemplateVersion";
CREATE TRIGGER crm_rule_template_version_guard BEFORE INSERT ON "CrmRuleTemplateVersion"
    FOR EACH ROW EXECUTE FUNCTION crm_rule_template_version_guard();
DROP TRIGGER IF EXISTS crm_rule_template_written_once ON "CrmRuleTemplateVersion";
CREATE TRIGGER crm_rule_template_written_once BEFORE UPDATE ON "CrmRuleTemplateVersion"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();

-- An application names a CRM rule of its own workspace and a template of its
-- own workspace's organization; a rollback undoes an application of the same
-- workspace and template. Written once.
CREATE OR REPLACE FUNCTION crm_rule_template_application_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    rule_module text;
    workspace_org text;
    template_org text;
    undone_template text;
    latest_sequence int;
BEGIN
    SELECT max("sequence") INTO latest_sequence FROM "CrmRuleTemplateApplication"
     WHERE "tenantId" = NEW."tenantId" AND "templateId" = NEW."templateId";
    IF NEW."sequence" IS DISTINCT FROM coalesce(latest_sequence, 0) + 1 THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_SEQUENCE: an act follows the one before it';
    END IF;
    SELECT "sourceModule"::text INTO rule_module
      FROM "AutomationRule" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."automationRuleId";
    IF rule_module IS DISTINCT FROM 'CRM' THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_RULE_NOT_CRM: an application names a CRM rule of its workspace';
    END IF;
    SELECT "organizationId" INTO workspace_org FROM "Tenant" WHERE "id" = NEW."tenantId";
    SELECT "organizationId" INTO template_org FROM "CrmRuleTemplate" WHERE "id" = NEW."templateId";
    IF workspace_org IS NULL OR template_org IS DISTINCT FROM workspace_org THEN
        RAISE EXCEPTION 'CRM_RULE_TEMPLATE_OTHER_ORGANIZATION: a workspace applies its own organization''s templates only';
    END IF;
    IF NEW."undoesApplicationId" IS NOT NULL THEN
        SELECT "templateId" INTO undone_template FROM "CrmRuleTemplateApplication"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."undoesApplicationId";
        IF undone_template IS DISTINCT FROM NEW."templateId" THEN
            RAISE EXCEPTION 'CRM_RULE_TEMPLATE_ROLLBACK_SCOPE: a rollback undoes an application of the same template here';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS crm_rule_template_application_guard ON "CrmRuleTemplateApplication";
CREATE TRIGGER crm_rule_template_application_guard BEFORE INSERT ON "CrmRuleTemplateApplication"
    FOR EACH ROW EXECUTE FUNCTION crm_rule_template_application_guard();
DROP TRIGGER IF EXISTS crm_rule_template_application_written_once ON "CrmRuleTemplateApplication";
CREATE TRIGGER crm_rule_template_application_written_once BEFORE UPDATE ON "CrmRuleTemplateApplication"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();

-- ─── Privileges ────────────────────────────────────────────────────────────
-- Templates are retired, never deleted; versions and applications are written
-- once. An organization's removal, run by the owning role, removes them all.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmRuleTemplate" TO app_user;
        REVOKE DELETE ON "CrmRuleTemplate" FROM app_user;
        GRANT SELECT, INSERT ON "CrmRuleTemplateVersion" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmRuleTemplateVersion" FROM app_user;
        GRANT SELECT, INSERT ON "CrmRuleTemplateApplication" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmRuleTemplateApplication" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- An application is its workspace's: tenant isolation and CRM's RESTRICTIVE
-- module policy, as on CRM's other automation tables. A template and its
-- versions are the organization's and carry no workspace: they are read and
-- written only by their usecases, which ask the organization first.
ALTER TABLE "CrmRuleTemplateApplication" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CrmRuleTemplateApplication" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CrmRuleTemplateApplication";
CREATE POLICY tenant_isolation ON "CrmRuleTemplateApplication"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "CrmRuleTemplateApplication";
CREATE POLICY tenant_isolation_insert ON "CrmRuleTemplateApplication" FOR INSERT
    WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "CrmRuleTemplateApplication";
CREATE POLICY superuser_bypass ON "CrmRuleTemplateApplication"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "CrmRuleTemplateApplication";
CREATE POLICY module_visibility ON "CrmRuleTemplateApplication" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
