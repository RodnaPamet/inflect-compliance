-- Islestone module 8.4e: a project's roadmap, or a page, shown to anyone with a link.
-- Two new tables; nothing that is there is changed but by the keys that point at it, so
-- the previous release runs beside it without noticing.
--
-- 1) Prisma's DDL,
--    with the CHECKs: a link shows one thing, keeps a hash and never an address, and ends.
-- 2) Grants.
-- 3) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-public-link-tables.test.ts).

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."PublicLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "pageId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "lastDay" DATE NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastOpenedOn" DATE,

    CONSTRAINT "PublicLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PublicLink_shows_one_thing" CHECK (num_nonnulls("projectId", "pageId") = 1),
    CONSTRAINT "PublicLink_token_hashed" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
    -- A day either way: the last day is one of the workspace's calendar, "createdAt" is UTC.
    CONSTRAINT "PublicLink_ends" CHECK ("lastDay" - "createdAt"::date BETWEEN -1 AND 366)
);

-- CreateTable
CREATE TABLE "pm"."TenantPublicLinkSettings" (
    "tenantId" TEXT NOT NULL,
    "linksOn" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantPublicLinkSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateIndex
CREATE UNIQUE INDEX "PublicLink_tokenHash_key" ON "pm"."PublicLink"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "PublicLink_tenantId_projectId_key" ON "pm"."PublicLink"("tenantId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicLink_tenantId_pageId_key" ON "pm"."PublicLink"("tenantId", "pageId");

-- AddForeignKey
ALTER TABLE "pm"."PublicLink" ADD CONSTRAINT "PublicLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PublicLink" ADD CONSTRAINT "PublicLink_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PublicLink" ADD CONSTRAINT "PublicLink_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TenantPublicLinkSettings" ADD CONSTRAINT "TenantPublicLinkSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Grants ────────────────────────────────────────────────────
-- What a link shows, its hash, its last day and who made it never change: a request
-- may note the day it was opened and nothing else. The switch is never deleted. The
-- REVOKEs are explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        REVOKE ALL ON "pm"."PublicLink", "pm"."TenantPublicLinkSettings" FROM app_user;
        GRANT SELECT, INSERT, DELETE ON "pm"."PublicLink" TO app_user;
        GRANT UPDATE ("lastOpenedOn") ON "pm"."PublicLink" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantPublicLinkSettings" TO app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."PublicLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PublicLink" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."PublicLink" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."PublicLink" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."PublicLink" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."PublicLink" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "pm"."TenantPublicLinkSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."TenantPublicLinkSettings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."TenantPublicLinkSettings" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."TenantPublicLinkSettings" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."TenantPublicLinkSettings" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."TenantPublicLinkSettings" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
