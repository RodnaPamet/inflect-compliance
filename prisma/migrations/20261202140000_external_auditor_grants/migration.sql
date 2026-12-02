-- #6042 (auditor step 13) — External auditor grants.
--
-- What an External auditor may read: per area VIEW (and DOWNLOAD on EVIDENCE
-- only), over the whole workspace or what the chosen audit cycles' frameworks
-- reach. Read fresh on every request by `src/lib/external-audit/authority.ts`;
-- applied by `src/app-layer/policies/external-audit-scope.ts`. NOTHING WRITES
-- these tables yet: invitations and the admin pane are Step 15 (#6044).
--
-- New tables and new enum types only, plus one additive unique index on
-- TenantInvite (the composite target of the grant's invite FK). No old
-- container reads any of it. Forward-only.

CREATE TYPE "ExternalAuditScopeMode" AS ENUM ('WORKSPACE', 'CYCLES');

CREATE TYPE "ExternalAuditArea" AS ENUM ('CONTROLS', 'EVIDENCE', 'POLICIES', 'RISKS', 'ASSETS', 'VENDORS', 'TESTS', 'FINDINGS', 'AUDITS', 'AUDIT_PACKS');

CREATE TABLE "ExternalAuditorGrant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "membershipId" TEXT,
    "inviteId" TEXT,
    "scopeMode" "ExternalAuditScopeMode" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalAuditorGrant_pkey" PRIMARY KEY ("id"),
    -- A grant belongs to exactly one of a membership (redeemed) or an
    -- invitation (not yet redeemed).
    CONSTRAINT "ExternalAuditorGrant_exactly_one_holder"
        CHECK (num_nonnulls("membershipId", "inviteId") = 1)
);

CREATE TABLE "ExternalAuditorGrantArea" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "area" "ExternalAuditArea" NOT NULL,
    "canView" BOOLEAN NOT NULL DEFAULT true,
    "canDownload" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ExternalAuditorGrantArea_pkey" PRIMARY KEY ("id"),
    -- Download implies view.
    CONSTRAINT "ExternalAuditorGrantArea_download_implies_view"
        CHECK (NOT "canDownload" OR "canView"),
    -- DOWNLOAD means evidence files only (owner decision).
    CONSTRAINT "ExternalAuditorGrantArea_download_evidence_only"
        CHECK (NOT "canDownload" OR "area" = 'EVIDENCE')
);

CREATE TABLE "ExternalAuditorGrantCycle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "auditCycleId" TEXT NOT NULL,

    CONSTRAINT "ExternalAuditorGrantCycle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExternalAuditorGrantTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scopeMode" "ExternalAuditScopeMode" NOT NULL DEFAULT 'WORKSPACE',
    "expiryDays" INTEGER NOT NULL DEFAULT 90,
    "areasJson" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalAuditorGrantTemplate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExternalAuditorGrantTemplate_expiry_days_range"
        CHECK ("expiryDays" BETWEEN 1 AND 365)
);

CREATE INDEX "ExternalAuditorGrant_tenantId_expiresAt_idx" ON "ExternalAuditorGrant"("tenantId", "expiresAt");
CREATE UNIQUE INDEX "ExternalAuditorGrant_id_tenantId_key" ON "ExternalAuditorGrant"("id", "tenantId");
CREATE UNIQUE INDEX "ExternalAuditorGrant_membershipId_tenantId_key" ON "ExternalAuditorGrant"("membershipId", "tenantId");
CREATE UNIQUE INDEX "ExternalAuditorGrant_inviteId_tenantId_key" ON "ExternalAuditorGrant"("inviteId", "tenantId");
CREATE INDEX "ExternalAuditorGrantArea_tenantId_grantId_idx" ON "ExternalAuditorGrantArea"("tenantId", "grantId");
CREATE UNIQUE INDEX "ExternalAuditorGrantArea_grantId_area_key" ON "ExternalAuditorGrantArea"("grantId", "area");
CREATE INDEX "ExternalAuditorGrantCycle_tenantId_grantId_idx" ON "ExternalAuditorGrantCycle"("tenantId", "grantId");
CREATE INDEX "ExternalAuditorGrantCycle_tenantId_auditCycleId_idx" ON "ExternalAuditorGrantCycle"("tenantId", "auditCycleId");
CREATE UNIQUE INDEX "ExternalAuditorGrantCycle_grantId_auditCycleId_key" ON "ExternalAuditorGrantCycle"("grantId", "auditCycleId");
CREATE UNIQUE INDEX "ExternalAuditorGrantTemplate_tenantId_key" ON "ExternalAuditorGrantTemplate"("tenantId");

-- The composite target of the grant's invite FK. `id` alone is unique; this
-- lets Postgres accept ("inviteId", "tenantId") -> ("id", "tenantId").
CREATE UNIQUE INDEX "TenantInvite_id_tenantId_key" ON "TenantInvite"("id", "tenantId");

ALTER TABLE "ExternalAuditorGrant" ADD CONSTRAINT "ExternalAuditorGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrant" ADD CONSTRAINT "ExternalAuditorGrant_membershipId_tenantId_fkey" FOREIGN KEY ("membershipId", "tenantId") REFERENCES "TenantMembership"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrant" ADD CONSTRAINT "ExternalAuditorGrant_inviteId_tenantId_fkey" FOREIGN KEY ("inviteId", "tenantId") REFERENCES "TenantInvite"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrantArea" ADD CONSTRAINT "ExternalAuditorGrantArea_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrantArea" ADD CONSTRAINT "ExternalAuditorGrantArea_grantId_tenantId_fkey" FOREIGN KEY ("grantId", "tenantId") REFERENCES "ExternalAuditorGrant"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrantCycle" ADD CONSTRAINT "ExternalAuditorGrantCycle_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrantCycle" ADD CONSTRAINT "ExternalAuditorGrantCycle_grantId_tenantId_fkey" FOREIGN KEY ("grantId", "tenantId") REFERENCES "ExternalAuditorGrant"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
-- Cascade: a deleted cycle takes its row with it, and the grant only narrows.
ALTER TABLE "ExternalAuditorGrantCycle" ADD CONSTRAINT "ExternalAuditorGrantCycle_auditCycleId_tenantId_fkey" FOREIGN KEY ("auditCycleId", "tenantId") REFERENCES "AuditCycle"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExternalAuditorGrantTemplate" ADD CONSTRAINT "ExternalAuditorGrantTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row-level security, the canonical block per table.

GRANT SELECT, INSERT, UPDATE, DELETE ON "ExternalAuditorGrant" TO app_user;
ALTER TABLE "ExternalAuditorGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalAuditorGrant" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ExternalAuditorGrant";
CREATE POLICY tenant_isolation ON "ExternalAuditorGrant"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ExternalAuditorGrant";
CREATE POLICY tenant_isolation_insert ON "ExternalAuditorGrant"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ExternalAuditorGrant";
CREATE POLICY superuser_bypass ON "ExternalAuditorGrant"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "ExternalAuditorGrantArea" TO app_user;
ALTER TABLE "ExternalAuditorGrantArea" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalAuditorGrantArea" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ExternalAuditorGrantArea";
CREATE POLICY tenant_isolation ON "ExternalAuditorGrantArea"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ExternalAuditorGrantArea";
CREATE POLICY tenant_isolation_insert ON "ExternalAuditorGrantArea"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ExternalAuditorGrantArea";
CREATE POLICY superuser_bypass ON "ExternalAuditorGrantArea"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "ExternalAuditorGrantCycle" TO app_user;
ALTER TABLE "ExternalAuditorGrantCycle" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalAuditorGrantCycle" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ExternalAuditorGrantCycle";
CREATE POLICY tenant_isolation ON "ExternalAuditorGrantCycle"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ExternalAuditorGrantCycle";
CREATE POLICY tenant_isolation_insert ON "ExternalAuditorGrantCycle"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ExternalAuditorGrantCycle";
CREATE POLICY superuser_bypass ON "ExternalAuditorGrantCycle"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "ExternalAuditorGrantTemplate" TO app_user;
ALTER TABLE "ExternalAuditorGrantTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExternalAuditorGrantTemplate" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ExternalAuditorGrantTemplate";
CREATE POLICY tenant_isolation ON "ExternalAuditorGrantTemplate"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ExternalAuditorGrantTemplate";
CREATE POLICY tenant_isolation_insert ON "ExternalAuditorGrantTemplate"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ExternalAuditorGrantTemplate";
CREATE POLICY superuser_bypass ON "ExternalAuditorGrantTemplate"
    USING (current_setting('role') != 'app_user');
