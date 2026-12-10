-- Agent-flow canvas Phase 3.2 (docs/ai-architecture/langflow.md; owner
-- decisions 2026-12-10): where each box of a profile's flow sits, stored ONE
-- record per profile, keyed by step key, outside every version. It is not
-- hashed and not versioned, so moving a box creates no version.
--
-- A new table and nothing else: no existing row or column changes. Positions
-- say nothing, so nothing here is encrypted.

CREATE TABLE "AgentProfileFlowLayout" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "layoutJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentProfileFlowLayout_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentProfileFlowLayout_tenantId_profileId_key"
    ON "AgentProfileFlowLayout"("tenantId", "profileId");
CREATE UNIQUE INDEX "AgentProfileFlowLayout_profileId_tenantId_key"
    ON "AgentProfileFlowLayout"("profileId", "tenantId");

ALTER TABLE "AgentProfileFlowLayout" ADD CONSTRAINT "AgentProfileFlowLayout_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProfileFlowLayout" ADD CONSTRAINT "AgentProfileFlowLayout_profileId_tenantId_fkey"
    FOREIGN KEY ("profileId", "tenantId") REFERENCES "AgentProfile"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The writer validates the shape; this is the backstop that the column holds
-- an object (a map of step key to position), never an array or a scalar.
ALTER TABLE "AgentProfileFlowLayout" ADD CONSTRAINT "AgentProfileFlowLayout_layout_is_object"
    CHECK (jsonb_typeof("layoutJson") = 'object');

ALTER TABLE "AgentProfileFlowLayout" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentProfileFlowLayout" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AgentProfileFlowLayout";
CREATE POLICY tenant_isolation ON "AgentProfileFlowLayout"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AgentProfileFlowLayout";
CREATE POLICY tenant_isolation_insert ON "AgentProfileFlowLayout"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AgentProfileFlowLayout";
CREATE POLICY superuser_bypass ON "AgentProfileFlowLayout"
    USING (current_setting('role') != 'app_user');
