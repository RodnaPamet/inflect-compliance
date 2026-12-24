-- Islestone module A37a: the projects an API key is limited to (module map;
-- Islestone's TenantApiKeyProject and TenantApiKey.limitedToProjects, its
-- sub-phase 5.2a, same licensor; its owner decision 648; the module map's
-- decision 824), in the `pm` schema.
--
-- The key itself is the Platform's TenantApiKey, unchanged. One row a limited
-- key, written in the transaction that creates the key and never changed.
--
-- 1) Prisma's DDL.
-- 2) What Prisma cannot declare: 1 to 50 projects; and a trigger that refuses a
--    key or a project of another workspace, which a plain foreign key cannot
--    (the Platform's key has no (id, tenantId) unique to point at).
-- 3) Grants: SELECT and INSERT only.
-- 4) Row-level security with the module-visibility policy.
--
-- The previous release reads none of this. Each construct has a catalogue test
-- (tests/integration/pm-api-keys.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."ApiKeyProjectLimit" (
    "apiKeyId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKeyProjectLimit_pkey" PRIMARY KEY ("apiKeyId")
);

-- CreateIndex
CREATE INDEX "ApiKeyProjectLimit_tenantId_apiKeyId_idx" ON "pm"."ApiKeyProjectLimit"("tenantId", "apiKeyId");

-- AddForeignKey
ALTER TABLE "pm"."ApiKeyProjectLimit" ADD CONSTRAINT "ApiKeyProjectLimit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ApiKeyProjectLimit" ADD CONSTRAINT "ApiKeyProjectLimit_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "TenantApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
-- A limit names somebody: an empty or NULL list would read as "no limit" to a careless reader.
ALTER TABLE "pm"."ApiKeyProjectLimit" ADD CONSTRAINT "ApiKeyProjectLimit_projects_bounded"
    CHECK ("projectIds" IS NOT NULL AND cardinality("projectIds") BETWEEN 1 AND 50);

CREATE OR REPLACE FUNCTION "pm"."api_key_project_limit_own_rows"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public."TenantApiKey" k WHERE k."id" = NEW."apiKeyId" AND k."tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'API_KEY_LIMIT_KEY: a limit names an API key of its own workspace' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF (SELECT count(*) FROM "pm"."Project" p WHERE p."tenantId" = NEW."tenantId" AND p."id" = ANY (NEW."projectIds"))
       <> cardinality(NEW."projectIds") THEN
        RAISE EXCEPTION 'API_KEY_LIMIT_PROJECTS: a limit names projects of its own workspace, each once' USING ERRCODE = 'foreign_key_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "api_key_project_limit_own_rows"
    BEFORE INSERT OR UPDATE ON "pm"."ApiKeyProjectLimit"
    FOR EACH ROW EXECUTE FUNCTION "pm"."api_key_project_limit_own_rows"();

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more. The
-- row goes only with its key or its workspace, by cascade.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "pm"."ApiKeyProjectLimit" TO app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON "pm"."ApiKeyProjectLimit" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ApiKeyProjectLimit']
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
