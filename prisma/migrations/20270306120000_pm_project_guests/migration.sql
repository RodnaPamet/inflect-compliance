-- Islestone module 8.4g: guests are let into a project. Two new tables; nothing that is
-- there is changed but by the keys that point at it, so the previous release runs beside
-- it without noticing. The role itself (PROJECT_GUEST) and a guest's level came with 8.4f,
-- which every container must run before anybody is invited: the deployment's switch
-- (PM_PROJECT_GUESTS) is closed in production until somebody opens it.
--
-- 1) Prisma's DDL, with the CHECKs: a level is one of three, and a workspace that hands
--    out levels hands out at least one.
-- 2) Grants.
-- 3) Row-level security with the module-visibility policy.
--
-- FORWARD-ONLY. Each construct has a test (tests/integration/pm-project-guest-tables.test.ts).

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."TenantGuestSettings" (
    "tenantId" TEXT NOT NULL,
    "guestsOn" BOOLEAN NOT NULL DEFAULT false,
    "levels" TEXT[] DEFAULT ARRAY['READ', 'COMMENT', 'CONTRIBUTE']::TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantGuestSettings_pkey" PRIMARY KEY ("tenantId"),
    -- COALESCE, because a CHECK that answers NULL lets the row through.
    CONSTRAINT "TenantGuestSettings_levels_known" CHECK (COALESCE(cardinality("levels") > 0 AND "levels" <@ ARRAY['READ', 'COMMENT', 'CONTRIBUTE']::TEXT[], false))
);

-- CreateTable
CREATE TABLE "pm"."ProjectGuestInvite" (
    "tenantId" TEXT NOT NULL,
    "inviteId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "guestLevel" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectGuestInvite_pkey" PRIMARY KEY ("inviteId", "projectId"),
    CONSTRAINT "ProjectGuestInvite_level_known" CHECK ("guestLevel" IN ('READ', 'COMMENT', 'CONTRIBUTE'))
);

-- CreateIndex
CREATE INDEX "ProjectGuestInvite_tenantId_projectId_idx" ON "pm"."ProjectGuestInvite"("tenantId", "projectId");

-- AddForeignKey
ALTER TABLE "pm"."TenantGuestSettings" ADD CONSTRAINT "TenantGuestSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectGuestInvite" ADD CONSTRAINT "ProjectGuestInvite_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectGuestInvite" ADD CONSTRAINT "ProjectGuestInvite_inviteId_tenantId_fkey" FOREIGN KEY ("inviteId", "tenantId") REFERENCES "TenantInvite"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectGuestInvite" ADD CONSTRAINT "ProjectGuestInvite_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Grants ────────────────────────────────────────────────────
-- A place in an invitation is written and taken away, never changed: another level is
-- another row, so that what somebody was offered is never edited under them. The switch
-- is never deleted. The REVOKEs are explicit because the schema's default privileges may
-- grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        REVOKE ALL ON "pm"."TenantGuestSettings", "pm"."ProjectGuestInvite" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantGuestSettings" TO app_user;
        GRANT SELECT, INSERT, DELETE ON "pm"."ProjectGuestInvite" TO app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."TenantGuestSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."TenantGuestSettings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."TenantGuestSettings" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."TenantGuestSettings" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."TenantGuestSettings" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."TenantGuestSettings" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "pm"."ProjectGuestInvite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."ProjectGuestInvite" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."ProjectGuestInvite" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."ProjectGuestInvite" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."ProjectGuestInvite" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."ProjectGuestInvite" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
