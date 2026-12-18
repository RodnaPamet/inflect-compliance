-- Infleqt Audit 4Uh (#6451; owner decisions 128-131): tags the firm puts on an
-- evidence request to sort its work. Created by typing; no list of tags apart
-- from these rows. Firm only: no client read selects one.

CREATE TABLE "AuditEvidenceRequestTag" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "tagLabel" TEXT NOT NULL,
    "tagKey" TEXT NOT NULL,
    "addedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestTag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuditEvidenceRequestTag_tenantId_requestId_tagKey_key" ON "AuditEvidenceRequestTag"("tenantId", "requestId", "tagKey");

CREATE INDEX "AuditEvidenceRequestTag_tenantId_tagKey_idx" ON "AuditEvidenceRequestTag"("tenantId", "tagKey");

ALTER TABLE "AuditEvidenceRequestTag" ADD CONSTRAINT "AuditEvidenceRequestTag_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestTag" ADD CONSTRAINT "AuditEvidenceRequestTag_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A label is present and short with no space at either end; its key is in
-- lower case, so the per-request unique key means one tag once whatever its
-- case. (The application folds the key; the database checks only that it is
-- folded, so the two need not agree on every script's case rules.)
ALTER TABLE "AuditEvidenceRequestTag" ADD CONSTRAINT "AuditEvidenceRequestTag_label_shape"
    CHECK (length("tagLabel") BETWEEN 1 AND 40 AND "tagLabel" = btrim("tagLabel"));
ALTER TABLE "AuditEvidenceRequestTag" ADD CONSTRAINT "AuditEvidenceRequestTag_key_folded"
    CHECK (length("tagKey") BETWEEN 1 AND 80 AND "tagKey" = lower("tagKey"));

-- A tag is added or removed, never changed.
CREATE OR REPLACE FUNCTION audit_evidence_request_tag_frozen() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'EVIDENCE_REQUEST_TAG_IMMUTABLE: a tag is added or removed, never changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_tag_frozen ON "AuditEvidenceRequestTag";
CREATE TRIGGER audit_evidence_request_tag_frozen
    BEFORE UPDATE ON "AuditEvidenceRequestTag"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_tag_frozen();

GRANT SELECT, INSERT, DELETE ON "AuditEvidenceRequestTag" TO app_user;
ALTER TABLE "AuditEvidenceRequestTag" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestTag" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestTag";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestTag"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestTag";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestTag"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestTag";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestTag"
    USING (current_setting('role') != 'app_user');
