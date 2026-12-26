-- Islestone module 8.2: a workspace's first steps on My Work and its sample
-- project, in the `pm` schema. One new column and one new table; nothing that is
-- there is changed, so the previous release runs beside it without noticing: it
-- inserts projects without the column, which is then false.
--
-- 1) Prisma's DDL: `Project.isSample`, true on a project that was made as the
--    workspace's sample and never changed afterwards; `FirstStepsEnd`, one row for
--    a member who closed the first steps or did them all. The membership cascades.
-- 2) A project is made a sample when it is made, or never: the trigger refuses a
--    later change, because the purge deletes a sample's own team with it and must
--    not be handed somebody's real one.
-- 3) Grants: a member's row is written once, and goes with the membership.
-- 4) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-first-steps.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- A constant default is kept in the catalogue: no row is rewritten.
-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN "isSample" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "pm"."FirstStepsEnd" (
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FirstStepsEnd_pkey" PRIMARY KEY ("tenantId","userId")
);

-- AddForeignKey
ALTER TABLE "pm"."FirstStepsEnd" ADD CONSTRAINT "FirstStepsEnd_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."FirstStepsEnd" ADD CONSTRAINT "FirstStepsEnd_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) A sample from its making on, or never ─────────────────────
CREATE FUNCTION "pm"."project_sample_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'A project is made as a sample or not at all' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER project_sample_immutable
    BEFORE UPDATE OF "isSample" ON "pm"."Project"
    FOR EACH ROW WHEN (OLD."isSample" IS DISTINCT FROM NEW."isSample")
    EXECUTE FUNCTION "pm"."project_sample_immutable"();

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "pm"."FirstStepsEnd" TO app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON "pm"."FirstStepsEnd" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."FirstStepsEnd" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."FirstStepsEnd" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."FirstStepsEnd" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."FirstStepsEnd" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."FirstStepsEnd" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."FirstStepsEnd" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
