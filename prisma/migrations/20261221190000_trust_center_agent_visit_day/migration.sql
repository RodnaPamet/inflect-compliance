-- Signed AI-agent visits to a trust center, counted per day and operator
-- (docs/ai-architecture/web-bot-auth.md, step 3.3).
--
-- Additive: one new table, nothing altered. A container of the previous build
-- never names it, and rolling the image back leaves it unread and unwritten.

CREATE TABLE "TrustCenterAgentVisitDay" (
    "tenantId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "operatorOrigin" TEXT NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TrustCenterAgentVisitDay_pkey" PRIMARY KEY ("tenantId", "day", "operatorOrigin")
);

ALTER TABLE "TrustCenterAgentVisitDay" ADD CONSTRAINT "TrustCenterAgentVisitDay_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What a row may name: the origin of an operator's key directory, or the one
-- overflow row. A DNS name is at most 253 characters and its last label starts
-- with a letter. So no path, no query, no address and no free text can be
-- stored here, whoever writes.
ALTER TABLE "TrustCenterAgentVisitDay" ADD CONSTRAINT "TrustCenterAgentVisitDay_operator_shape"
    CHECK ("operatorOrigin" = 'other'
        OR ("operatorOrigin" ~ '^https://([a-z0-9-]+[.])+[a-z][a-z0-9-]*$' AND char_length("operatorOrigin") <= 261));
ALTER TABLE "TrustCenterAgentVisitDay" ADD CONSTRAINT "TrustCenterAgentVisitDay_visits_positive"
    CHECK ("visits" > 0);

-- ─── Row-level security ───
-- The public page counts as the table owner, having no tenant context. The
-- application role only reads, so no signed-in path can write a count. The
-- default privileges grant a new table in full: revoked by name.
GRANT SELECT ON "TrustCenterAgentVisitDay" TO app_user;
REVOKE INSERT, UPDATE, DELETE ON "TrustCenterAgentVisitDay" FROM app_user;
ALTER TABLE "TrustCenterAgentVisitDay" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrustCenterAgentVisitDay" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TrustCenterAgentVisitDay";
CREATE POLICY tenant_isolation ON "TrustCenterAgentVisitDay"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "TrustCenterAgentVisitDay";
CREATE POLICY tenant_isolation_insert ON "TrustCenterAgentVisitDay"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "TrustCenterAgentVisitDay";
CREATE POLICY superuser_bypass ON "TrustCenterAgentVisitDay"
    USING (current_setting('role') != 'app_user');
