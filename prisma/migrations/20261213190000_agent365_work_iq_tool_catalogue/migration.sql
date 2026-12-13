-- Microsoft Agent 365, Step 5b2 (#6340): the tool list a reviewer read from a
-- Work IQ server with their own Microsoft sign-in, kept for 15 minutes so it
-- can be pinned (owner decisions of 2026-12-13). The definitions only: no
-- token is stored.
--
-- Additive: one new table. A previous build neither reads nor writes it.

CREATE TABLE "Agent365WorkIqToolCatalogue" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "readByUserId" TEXT NOT NULL,
    "toolsJson" TEXT NOT NULL,
    "advertised" INTEGER NOT NULL,
    "truncated" BOOLEAN NOT NULL,
    "refusedNames" INTEGER NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Agent365WorkIqToolCatalogue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Agent365WorkIqToolCatalogue_id_tenantId_key" ON "Agent365WorkIqToolCatalogue"("id", "tenantId");
CREATE UNIQUE INDEX "Agent365WorkIqToolCatalogue_tenantId_connectionId_key" ON "Agent365WorkIqToolCatalogue"("tenantId", "connectionId");
CREATE INDEX "Agent365WorkIqToolCatalogue_tenantId_expiresAt_idx" ON "Agent365WorkIqToolCatalogue"("tenantId", "expiresAt");

ALTER TABLE "Agent365WorkIqToolCatalogue" ADD CONSTRAINT "Agent365WorkIqToolCatalogue_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A list is kept for at most 15 minutes, and counts are never negative.
ALTER TABLE "Agent365WorkIqToolCatalogue" ADD CONSTRAINT "Agent365WorkIqToolCatalogue_shape"
    CHECK ("expiresAt" > "readAt"
       AND "expiresAt" <= "readAt" + interval '15 minutes'
       AND "advertised" >= 0
       AND "refusedNames" >= 0);

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════
--
-- app_user writes and deletes through the one usecase (a read replaces the
-- connection's row; the sweep deletes expired ones).
GRANT SELECT, INSERT, UPDATE, DELETE ON "Agent365WorkIqToolCatalogue" TO app_user;
ALTER TABLE "Agent365WorkIqToolCatalogue" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent365WorkIqToolCatalogue" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Agent365WorkIqToolCatalogue";
CREATE POLICY tenant_isolation ON "Agent365WorkIqToolCatalogue"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Agent365WorkIqToolCatalogue";
CREATE POLICY tenant_isolation_insert ON "Agent365WorkIqToolCatalogue"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Agent365WorkIqToolCatalogue";
CREATE POLICY superuser_bypass ON "Agent365WorkIqToolCatalogue"
    USING (current_setting('role') != 'app_user');
