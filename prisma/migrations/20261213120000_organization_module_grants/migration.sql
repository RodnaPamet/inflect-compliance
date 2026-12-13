-- Inflect Business P02.1 (decision U26: module → organization → workspace).
--
-- A module (CRM, ERP) is granted to an ORGANIZATION; every live workspace
-- under it holds the module unless an organization admin switched it off for
-- that workspace. Additive only: two new tables and one enum. Nothing reads
-- them until the release flag (MODULE_PREVIEW_*_TENANTS) also names the
-- workspace, so this deploy changes no one's access.

CREATE TYPE "GrantedModule" AS ENUM ('CRM', 'ERP');

-- ═══════════════════════════════════════════════════════════════════
-- OrganizationModuleGrant (organization-scoped, no tenantId)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE "OrganizationModuleGrant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrganizationModuleGrant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrganizationModuleGrant_organizationId_module_key" ON "OrganizationModuleGrant"("organizationId", "module");
ALTER TABLE "OrganizationModuleGrant" ADD CONSTRAINT "OrganizationModuleGrant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A revocation is never earlier than the grant it ends.
ALTER TABLE "OrganizationModuleGrant" ADD CONSTRAINT "OrganizationModuleGrant_revoked_after_granted"
    CHECK ("revokedAt" IS NULL OR "revokedAt" >= "grantedAt");
GRANT SELECT, INSERT, UPDATE, DELETE ON "OrganizationModuleGrant" TO app_user;

-- ═══════════════════════════════════════════════════════════════════
-- TenantModuleOptOut (tenant-scoped)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE "TenantModuleOptOut" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TenantModuleOptOut_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TenantModuleOptOut_tenantId_module_key" ON "TenantModuleOptOut"("tenantId", "module");
ALTER TABLE "TenantModuleOptOut" ADD CONSTRAINT "TenantModuleOptOut_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE, DELETE ON "TenantModuleOptOut" TO app_user;
ALTER TABLE "TenantModuleOptOut" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantModuleOptOut" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TenantModuleOptOut";
CREATE POLICY tenant_isolation ON "TenantModuleOptOut"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "TenantModuleOptOut";
CREATE POLICY tenant_isolation_insert ON "TenantModuleOptOut"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "TenantModuleOptOut";
CREATE POLICY superuser_bypass ON "TenantModuleOptOut"
    USING (current_setting('role') != 'app_user');

-- ═══════════════════════════════════════════════════════════════════
-- The four org audit actions the grant writer records
-- (src/app-layer/usecases/org-module-grants.ts).
-- ═══════════════════════════════════════════════════════════════════
ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_GRANTED';
ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_REVOKED';
ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_WORKSPACE_OPTED_OUT';
ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_WORKSPACE_OPTED_IN';
