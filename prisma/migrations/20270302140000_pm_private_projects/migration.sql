-- Islestone module 8.4b: a project can be private, and who is in it. One new column
-- on `Project` with a constant default, so no row is rewritten, and one new table.
-- Nothing writes either in this release (8.4d does, a release later): the release
-- before this one reads neither, so beside it a private project would be shown to
-- everybody.
--
-- 1) Prisma's DDL.
-- 2) The index that answers "is any project here private?" alone.
-- 3) Grants: a row is put in and taken out, never changed.
-- 4) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-private-projects.test.ts).

-- The column and the foreign keys take short locks on tables everything reads, and
-- wait for them without a limit: a migration that gives up is recorded as failed, and
-- the application then does not start until somebody repairs it by hand.

-- ─── 1) Column and table ──────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "pm"."ProjectMember" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateIndex
CREATE INDEX "ProjectMember_tenantId_userId_idx" ON "pm"."ProjectMember"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "ProjectMember_tenantId_projectId_idx" ON "pm"."ProjectMember"("tenantId", "projectId");

-- AddForeignKey
ALTER TABLE "pm"."ProjectMember" ADD CONSTRAINT "ProjectMember_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectMember" ADD CONSTRAINT "ProjectMember_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Is any project of the workspace private? ──────────────────
-- Asked by nearly every read of the module. Empty while none is, so the answer is
-- one page of an empty index. `ProjectAccessRepository.accessOf` writes the
-- condition as a literal, which a partial index needs.
CREATE INDEX "Project_private" ON "pm"."Project"("tenantId", "id") WHERE "isPrivate";

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, DELETE ON "pm"."ProjectMember" TO app_user;
        REVOKE UPDATE, TRUNCATE ON "pm"."ProjectMember" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."ProjectMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."ProjectMember" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."ProjectMember" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."ProjectMember" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."ProjectMember" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."ProjectMember" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
