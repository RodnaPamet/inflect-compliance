-- Islestone module A7c2: the PM module's project templates (module map;
-- Islestone's sub-phase 2.5c, same licensor; its owner decisions 71 and 73),
-- in the `pm` schema.
--
-- 1) Prisma's DDL for ProjectTemplate, with the edit Prisma cannot express:
--    "sortKey" is COLLATE "C" (byte order, as every sort key).
-- 2) A CHECK keeping the content's version to the one the application writes.
-- 3) The grants, 4) row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-project-templates.test.ts).
--
-- ProjectTemplate.contentJson is encrypted under the workspace key by the
-- application (src/lib/security/encrypted-fields.ts); the database sees
-- ciphertext. A template carries no person.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "pm"."ProjectTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contentJson" TEXT NOT NULL,
    "contentVersion" INTEGER NOT NULL DEFAULT 1,
    "sortKey" TEXT COLLATE "C" NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectTemplate_tenantId_sortKey_idx" ON "pm"."ProjectTemplate"("tenantId", "sortKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectTemplate_id_tenantId_key" ON "pm"."ProjectTemplate"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectTemplate_tenantId_name_key" ON "pm"."ProjectTemplate"("tenantId", "name");

-- AddForeignKey
ALTER TABLE "pm"."ProjectTemplate" ADD CONSTRAINT "ProjectTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECK ─────────────────────────────────────────────────────

ALTER TABLE "pm"."ProjectTemplate" ADD CONSTRAINT "ProjectTemplate_content_version"
    CHECK ("contentVersion" = 1);

-- ─── 3) Grants ────────────────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ProjectTemplate" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ProjectTemplate']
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
