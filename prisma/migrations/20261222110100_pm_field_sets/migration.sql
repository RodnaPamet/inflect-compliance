-- Islestone module A10b: field sets (Islestone's sub-phase 2.4b, its owner
-- decisions 101 and 108 to 112, same licensor), in the `pm` schema.
--
-- 1) Prisma's DDL for FieldRequirement, WorkItemTypeField and the CustomField
--    unique its composite FK targets.
-- 2) What Prisma cannot declare: the CHECKs and the two partial uniques.
-- 3) The grant, 4) row-level security with the module-visibility policy. Each
--    construct has a catalogue test (tests/integration/pm-field-sets.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "pm"."FieldRequirement" AS ENUM ('REQUIRED', 'OPTIONAL', 'HIDDEN');

-- CreateTable
CREATE TABLE "pm"."WorkItemTypeField" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "projectId" TEXT,
    "builtInField" TEXT,
    "customFieldId" TEXT,
    "requirement" "pm"."FieldRequirement" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkItemTypeField_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkItemTypeField_tenantId_typeId_idx" ON "pm"."WorkItemTypeField"("tenantId", "typeId");

-- CreateIndex
CREATE INDEX "WorkItemTypeField_tenantId_projectId_typeId_idx" ON "pm"."WorkItemTypeField"("tenantId", "projectId", "typeId");

-- CreateIndex
CREATE INDEX "WorkItemTypeField_tenantId_customFieldId_idx" ON "pm"."WorkItemTypeField"("tenantId", "customFieldId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomField_id_projectId_tenantId_key" ON "pm"."CustomField"("id", "projectId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_typeId_tenantId_fkey" FOREIGN KEY ("typeId", "tenantId") REFERENCES "pm"."WorkItemType"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_customFieldId_projectId_tenantId_fkey" FOREIGN KEY ("customFieldId", "projectId", "tenantId") REFERENCES "pm"."CustomField"("id", "projectId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) The CHECKs and the partial uniques ────────────────────────
--
-- A rule names exactly one field: a built-in one (workspace-wide, no project)
-- or a custom one (in its project). The built-in names are
-- CONFIGURABLE_BUILT_IN_FIELDS (src/lib/pm/work-items/field-sets.ts); a later
-- field (the goal, the estimate) widens this CHECK in its own migration. The
-- answer is shown or hidden, never required.
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_one_field"
    CHECK (("builtInField" IS NULL) <> ("customFieldId" IS NULL));
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_scope"
    CHECK (("builtInField" IS NOT NULL AND "projectId" IS NULL) OR ("customFieldId" IS NOT NULL AND "projectId" IS NOT NULL));
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_built_in_known"
    CHECK ("builtInField" IS NULL OR "builtInField" IN
        ('description', 'assignee', 'waitingOn', 'priority', 'labels', 'startDate', 'dueDate', 'cycle', 'milestone', 'answer'));
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_answer_never_required"
    CHECK (NOT ("builtInField" = 'answer' AND "requirement" = 'REQUIRED'));

-- One rule per type and field.
CREATE UNIQUE INDEX "WorkItemTypeField_one_built_in_rule"
    ON "pm"."WorkItemTypeField" ("tenantId", "typeId", "builtInField") WHERE "builtInField" IS NOT NULL;
CREATE UNIQUE INDEX "WorkItemTypeField_one_custom_rule"
    ON "pm"."WorkItemTypeField" ("tenantId", "typeId", "customFieldId") WHERE "customFieldId" IS NOT NULL;

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemTypeField" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemTypeField']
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
