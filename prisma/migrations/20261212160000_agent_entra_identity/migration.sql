-- Microsoft Agent 365, Step 2 (#6337): the Entra agent identity a person
-- created for a registered agent in the customer's own tenant
-- (docs/microsoft-agent-365-integration-design.md; owner decisions of
-- 2026-12-12: explicit per agent, the owner as sponsor, no write ladder).
--
-- Additive only: one new table. No existing row, column or type changes, so a
-- container still running the previous build reads every table it knew.

-- CreateTable
CREATE TABLE "AgentEntraIdentity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "registeredAgentId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "entraTenantId" TEXT NOT NULL,
    "blueprintAppId" TEXT NOT NULL,
    "entraObjectId" TEXT,
    "entraAppId" TEXT,
    "sponsorObjectId" TEXT,
    "registeredByUserId" TEXT NOT NULL,
    "registeredAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentEntraIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentEntraIdentity_id_tenantId_key" ON "AgentEntraIdentity"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentEntraIdentity_registeredAgentId_tenantId_key" ON "AgentEntraIdentity"("registeredAgentId", "tenantId");

-- CreateIndex
CREATE INDEX "AgentEntraIdentity_tenantId_registeredAgentId_idx" ON "AgentEntraIdentity"("tenantId", "registeredAgentId");

-- CreateIndex
CREATE INDEX "AgentEntraIdentity_tenantId_state_idx" ON "AgentEntraIdentity"("tenantId", "state");

-- CreateIndex
CREATE INDEX "AgentEntraIdentity_tenantId_connectionId_idx" ON "AgentEntraIdentity"("tenantId", "connectionId");

-- AddForeignKey
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: the identity row goes with its register row.
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_registeredAgentId_tenantId_fkey" FOREIGN KEY ("registeredAgentId", "tenantId") REFERENCES "RegisteredAgent"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- The shape of a row
-- ═══════════════════════════════════════════════════════════════════
-- Three states. A PENDING row has claimed the agent and holds no Entra ids
-- yet; an ACTIVE or DELETED row holds both ids and the time it was
-- registered; a DELETED row also says who removed it and when. The Entra ids
-- are GUIDs, so nothing else can be stored where a Graph URL is later built.
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_state_known"
    CHECK ("state" IN ('PENDING', 'ACTIVE', 'DELETED'));
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_state_shape"
    CHECK (("state" = 'PENDING' AND "entraObjectId" IS NULL AND "entraAppId" IS NULL AND "registeredAt" IS NULL)
        OR ("state" IN ('ACTIVE', 'DELETED') AND "entraObjectId" IS NOT NULL AND "entraAppId" IS NOT NULL AND "registeredAt" IS NOT NULL));
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_deleted_shape"
    CHECK (("state" = 'DELETED') = ("deletedAt" IS NOT NULL AND "deletedByUserId" IS NOT NULL));
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_guid_shape"
    CHECK ("entraTenantId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND "blueprintAppId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND ("entraObjectId" IS NULL OR "entraObjectId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       AND ("entraAppId" IS NULL OR "entraAppId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       AND ("sponsorObjectId" IS NULL OR "sponsorObjectId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security
-- ═══════════════════════════════════════════════════════════════════
GRANT SELECT, INSERT, UPDATE, DELETE ON "AgentEntraIdentity" TO app_user;
ALTER TABLE "AgentEntraIdentity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentEntraIdentity" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AgentEntraIdentity";
CREATE POLICY tenant_isolation ON "AgentEntraIdentity"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AgentEntraIdentity";
CREATE POLICY tenant_isolation_insert ON "AgentEntraIdentity"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AgentEntraIdentity";
CREATE POLICY superuser_bypass ON "AgentEntraIdentity"
    USING (current_setting('role') != 'app_user');
