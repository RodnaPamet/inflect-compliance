-- Infleqt Audit 4Uf (#6449; owner decisions 120-123): template files the firm
-- attaches to an evidence request for the client to download. A row holds one
-- stored file; it is added and removed, never changed.

CREATE TABLE "AuditEvidenceRequestTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "addedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestTemplate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditEvidenceRequestTemplate_tenantId_requestId_createdAt_idx" ON "AuditEvidenceRequestTemplate"("tenantId", "requestId", "createdAt");

CREATE INDEX "AuditEvidenceRequestTemplate_tenantId_fileRecordId_idx" ON "AuditEvidenceRequestTemplate"("tenantId", "fileRecordId");

ALTER TABLE "AuditEvidenceRequestTemplate" ADD CONSTRAINT "AuditEvidenceRequestTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestTemplate" ADD CONSTRAINT "AuditEvidenceRequestTemplate_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestTemplate" ADD CONSTRAINT "AuditEvidenceRequestTemplate_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A template is added or removed, never edited: no writer changes a row.
CREATE OR REPLACE FUNCTION audit_evidence_request_template_frozen() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'EVIDENCE_REQUEST_TEMPLATE_IMMUTABLE: a template is added or removed, never changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_template_frozen ON "AuditEvidenceRequestTemplate";
CREATE TRIGGER audit_evidence_request_template_frozen
    BEFORE UPDATE ON "AuditEvidenceRequestTemplate"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_template_frozen();

GRANT SELECT, INSERT, DELETE ON "AuditEvidenceRequestTemplate" TO app_user;
ALTER TABLE "AuditEvidenceRequestTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestTemplate" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestTemplate";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestTemplate"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestTemplate";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestTemplate"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestTemplate";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestTemplate"
    USING (current_setting('role') != 'app_user');
