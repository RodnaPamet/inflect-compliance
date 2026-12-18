-- Infleqt Audit 4Uk (#6454; owner decisions 143-147): a person's bell for one
-- evidence request. No row is the default (today's rules). ON hears every step
-- and every comment of the request; OFF hears nothing from it. Firm people
-- only, each their own; never copied forward.

CREATE TABLE "AuditEvidenceRequestBell" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bellOn" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditEvidenceRequestBell_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuditEvidenceRequestBell_tenantId_requestId_userId_key" ON "AuditEvidenceRequestBell"("tenantId", "requestId", "userId");

CREATE INDEX "AuditEvidenceRequestBell_tenantId_userId_idx" ON "AuditEvidenceRequestBell"("tenantId", "userId");

ALTER TABLE "AuditEvidenceRequestBell" ADD CONSTRAINT "AuditEvidenceRequestBell_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestBell" ADD CONSTRAINT "AuditEvidenceRequestBell_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A bell names its request and its person once; only the choice moves.
CREATE OR REPLACE FUNCTION audit_evidence_request_bell_identity() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
       OR NEW."userId" IS DISTINCT FROM OLD."userId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_BELL_IDENTITY: a bell keeps its request and its person'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_bell_identity ON "AuditEvidenceRequestBell";
CREATE TRIGGER audit_evidence_request_bell_identity
    BEFORE UPDATE ON "AuditEvidenceRequestBell"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_bell_identity();

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestBell" TO app_user;
ALTER TABLE "AuditEvidenceRequestBell" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestBell" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestBell";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestBell"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestBell";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestBell"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestBell";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestBell"
    USING (current_setting('role') != 'app_user');
