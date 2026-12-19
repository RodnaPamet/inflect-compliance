-- Islestone module A7c1: the PM module's item templates (module map;
-- Islestone's sub-phase 2.5c, same licensor; its owner decisions 71 and 73),
-- in the `pm` schema.
--
-- 1) Prisma's DDL for WorkItemTemplate and WorkItemTemplateLabel, with the
--    edit Prisma cannot express: "sortKey" is COLLATE "C" (byte order, as
--    every sort key).
-- 2) A CHECK keeping a template's "dueInDays" between 0 and 3650.
-- 3) The grants, 4) row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-item-templates.test.ts).
--
-- WorkItemTemplate.description and .descriptionJson are encrypted under the
-- workspace key by the application (src/lib/security/encrypted-fields.ts);
-- the database sees ciphertext. A template's assignee has no key: the
-- module's member-removal hook clears it, as it unassigns items.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "pm"."WorkItemTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "descriptionJson" TEXT,
    "typeId" TEXT,
    "priority" "pm"."WorkItemPriority" NOT NULL DEFAULT 'NONE',
    "assigneeId" TEXT,
    "dueInDays" INTEGER,
    "customFieldValuesJson" JSONB,
    "subItemsJson" JSONB,
    "sortKey" TEXT COLLATE "C" NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkItemTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkItemTemplateLabel" (
    "tenantId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemTemplateLabel_pkey" PRIMARY KEY ("templateId","labelId")
);

-- CreateIndex
CREATE INDEX "WorkItemTemplate_tenantId_projectId_sortKey_idx" ON "pm"."WorkItemTemplate"("tenantId", "projectId", "sortKey");

-- CreateIndex
CREATE INDEX "WorkItemTemplate_tenantId_typeId_idx" ON "pm"."WorkItemTemplate"("tenantId", "typeId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTemplate_id_tenantId_key" ON "pm"."WorkItemTemplate"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTemplate_tenantId_projectId_name_key" ON "pm"."WorkItemTemplate"("tenantId", "projectId", "name");

-- CreateIndex
CREATE INDEX "WorkItemTemplateLabel_tenantId_templateId_idx" ON "pm"."WorkItemTemplateLabel"("tenantId", "templateId");

-- CreateIndex
CREATE INDEX "WorkItemTemplateLabel_tenantId_labelId_idx" ON "pm"."WorkItemTemplateLabel"("tenantId", "labelId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_typeId_tenantId_fkey" FOREIGN KEY ("typeId", "tenantId") REFERENCES "pm"."WorkItemType"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplateLabel" ADD CONSTRAINT "WorkItemTemplateLabel_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplateLabel" ADD CONSTRAINT "WorkItemTemplateLabel_templateId_tenantId_fkey" FOREIGN KEY ("templateId", "tenantId") REFERENCES "pm"."WorkItemTemplate"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTemplateLabel" ADD CONSTRAINT "WorkItemTemplateLabel_labelId_tenantId_fkey" FOREIGN KEY ("labelId", "tenantId") REFERENCES "pm"."Label"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECK ─────────────────────────────────────────────────────

ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_due_in_days_range"
    CHECK ("dueInDays" IS NULL OR ("dueInDays" >= 0 AND "dueInDays" <= 3650));

-- ─── 3) Grants ────────────────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemTemplate" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemTemplateLabel" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemTemplate', 'WorkItemTemplateLabel']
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
