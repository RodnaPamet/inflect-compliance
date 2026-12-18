-- Infleqt Audit 4Ue (#6448; owner decisions 116-119): the firm's notes on an
-- evidence request. A dated list, each note by one author, firm only; the
-- text is encrypted at rest by the application (Epic B manifest).

CREATE TABLE "AuditEvidenceRequestNote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "noteText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "editedAt" TIMESTAMP(3),

    CONSTRAINT "AuditEvidenceRequestNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditEvidenceRequestNote_tenantId_requestId_createdAt_idx" ON "AuditEvidenceRequestNote"("tenantId", "requestId", "createdAt");

ALTER TABLE "AuditEvidenceRequestNote" ADD CONSTRAINT "AuditEvidenceRequestNote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestNote" ADD CONSTRAINT "AuditEvidenceRequestNote_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequestNote" ADD CONSTRAINT "AuditEvidenceRequestNote_text_present"
    CHECK (length(btrim("noteText")) > 0);
ALTER TABLE "AuditEvidenceRequestNote" ADD CONSTRAINT "AuditEvidenceRequestNote_edited_after_written"
    CHECK ("editedAt" IS NULL OR "editedAt" >= "createdAt");

-- Who wrote a note, on which request and when never change, and an edit time
-- once stamped never goes back. The text itself may change: an author's edit
-- (the usecase stamps editedAt) and the key-rotation sweeps' re-wrap of the
-- ciphertext look alike here, so the stamp is the usecase's to write.
CREATE OR REPLACE FUNCTION audit_evidence_request_note_frozen() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
       OR NEW."authorUserId" IS DISTINCT FROM OLD."authorUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR (OLD."editedAt" IS NOT NULL AND NEW."editedAt" IS NULL)
       OR (NEW."editedAt" IS NOT NULL AND OLD."editedAt" IS NOT NULL AND NEW."editedAt" < OLD."editedAt") THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_NOTE_IMMUTABLE: a note keeps its author, request and time written'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_note_frozen ON "AuditEvidenceRequestNote";
CREATE TRIGGER audit_evidence_request_note_frozen
    BEFORE UPDATE ON "AuditEvidenceRequestNote"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_note_frozen();

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestNote" TO app_user;
ALTER TABLE "AuditEvidenceRequestNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestNote" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestNote";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestNote"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestNote";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestNote"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestNote";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestNote"
    USING (current_setting('role') != 'app_user');
