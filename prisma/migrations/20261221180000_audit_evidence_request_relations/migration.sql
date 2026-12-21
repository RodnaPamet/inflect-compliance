-- Infleqt Audit 4Uo (#6458; owner decisions 160-163): two related evidence
-- requests of one workspace, whatever their audits. One row per pair, in id
-- order, so a link reads the same from either side. Firm only: no client read
-- selects one. Never copied forward.

CREATE TABLE "AuditEvidenceRequestRelation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "firstRequestId" TEXT NOT NULL,
    "secondRequestId" TEXT NOT NULL,
    "linkedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestRelation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuditEvidenceRequestRelation_tenantId_firstRequestId_secondRequestId_key" ON "AuditEvidenceRequestRelation"("tenantId", "firstRequestId", "secondRequestId");

CREATE INDEX "AuditEvidenceRequestRelation_tenantId_secondRequestId_idx" ON "AuditEvidenceRequestRelation"("tenantId", "secondRequestId");

ALTER TABLE "AuditEvidenceRequestRelation" ADD CONSTRAINT "AuditEvidenceRequestRelation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Both requests carry the row's tenant, so a link never crosses workspaces.
ALTER TABLE "AuditEvidenceRequestRelation" ADD CONSTRAINT "AuditEvidenceRequestRelation_firstRequestId_tenantId_fkey" FOREIGN KEY ("firstRequestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestRelation" ADD CONSTRAINT "AuditEvidenceRequestRelation_secondRequestId_tenantId_fkey" FOREIGN KEY ("secondRequestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- In id order: one row per pair, and a request never related to itself.
ALTER TABLE "AuditEvidenceRequestRelation" ADD CONSTRAINT "AuditEvidenceRequestRelation_ordered_pair"
    CHECK ("firstRequestId" < "secondRequestId");

-- A link is added or removed, never changed.
CREATE OR REPLACE FUNCTION audit_evidence_request_relation_frozen() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'EVIDENCE_REQUEST_RELATION_IMMUTABLE: a link between requests is added or removed, never changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_relation_frozen ON "AuditEvidenceRequestRelation";
CREATE TRIGGER audit_evidence_request_relation_frozen
    BEFORE UPDATE ON "AuditEvidenceRequestRelation"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_relation_frozen();

GRANT SELECT, INSERT, DELETE ON "AuditEvidenceRequestRelation" TO app_user;
ALTER TABLE "AuditEvidenceRequestRelation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestRelation" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestRelation";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestRelation"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestRelation";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestRelation"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestRelation";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestRelation"
    USING (current_setting('role') != 'app_user');
