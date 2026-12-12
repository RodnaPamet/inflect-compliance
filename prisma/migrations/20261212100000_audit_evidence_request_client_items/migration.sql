-- Infleqt Audit 3b (#6237): what a person at the audited company provides on an
-- evidence request through the Client namespace — an uploaded file or a web
-- link — held on the request ALONE (owner decisions 61-66). An auditor's
-- acceptance promotes each item into the Evidence register.
--
-- Additive only: a new enum type and a new table. No existing row, column or
-- enum value changes, so a container still running the previous build reads
-- every table it knew exactly as before.

-- CreateEnum
CREATE TYPE "AuditEvidenceRequestClientItemKind" AS ENUM ('FILE', 'LINK');

-- CreateTable
CREATE TABLE "AuditEvidenceRequestClientItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" "AuditEvidenceRequestClientItemKind" NOT NULL,
    "fileRecordId" TEXT,
    "webAddress" TEXT,
    "title" TEXT NOT NULL,
    "addedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "promotedEvidenceId" TEXT,
    "promotedAt" TIMESTAMP(3),

    CONSTRAINT "AuditEvidenceRequestClientItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestClientItem_tenantId_requestId_createdAt_idx" ON "AuditEvidenceRequestClientItem"("tenantId", "requestId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestClientItem_tenantId_fileRecordId_idx" ON "AuditEvidenceRequestClientItem"("tenantId", "fileRecordId");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestClientItem_tenantId_promotedEvidenceId_idx" ON "AuditEvidenceRequestClientItem"("tenantId", "promotedEvidenceId");

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: an item goes with its request.
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a file record is never hard-deleted under an item (a removal
-- deletes the item first and then marks the record DELETED).
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: a purged Evidence row leaves the item standing, its promotion
-- reference cleared. Column-scoped, so the composite FK never nulls tenantId.
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_promotedEvidenceId_tenantId_fkey" FOREIGN KEY ("promotedEvidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE SET NULL ("promotedEvidenceId") ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- The shape of an item
-- ═══════════════════════════════════════════════════════════════════
-- A FILE holds a file record and no address; a LINK holds an address and no
-- file. The address is ciphertext at rest, so only its NULL-ness is asserted. A
-- title is never empty. A promotion stamps both columns at once, and only the
-- evidence reference may later be cleared (by the SET NULL above).
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_kind_shape"
    CHECK (("kind" = 'FILE' AND "fileRecordId" IS NOT NULL AND "webAddress" IS NULL)
        OR ("kind" = 'LINK' AND "webAddress" IS NOT NULL AND "fileRecordId" IS NULL));
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_title_present"
    CHECK (length(btrim("title")) > 0);
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_promoted_shape"
    CHECK ("promotedEvidenceId" IS NULL OR "promotedAt" IS NOT NULL);

-- What an item holds, who added it and when never change; a promotion is
-- stamped once. The only later writes are the promotion stamp and the FK's
-- SET NULL of a purged evidence reference. `webAddress` is left out on purpose: it is
-- ciphertext, and the tenant-DEK and master-KEK sweeps re-wrap it with a raw
-- UPDATE; no code path writes it after the insert.
CREATE OR REPLACE FUNCTION audit_evidence_request_client_item_frozen() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
       OR NEW."kind" IS DISTINCT FROM OLD."kind"
       OR NEW."fileRecordId" IS DISTINCT FROM OLD."fileRecordId"
       OR NEW."title" IS DISTINCT FROM OLD."title"
       OR NEW."addedByUserId" IS DISTINCT FROM OLD."addedByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR (OLD."promotedAt" IS NOT NULL AND NEW."promotedAt" IS DISTINCT FROM OLD."promotedAt")
       OR (OLD."promotedEvidenceId" IS NOT NULL AND NEW."promotedEvidenceId" IS NOT NULL
           AND NEW."promotedEvidenceId" IS DISTINCT FROM OLD."promotedEvidenceId")
       OR (OLD."promotedAt" IS NULL AND OLD."promotedEvidenceId" IS NULL
           AND NEW."promotedAt" IS NULL AND NEW."promotedEvidenceId" IS NOT NULL) THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_CLIENT_ITEM_IMMUTABLE: what a client item holds never changes, and its promotion is stamped once'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_client_item_frozen ON "AuditEvidenceRequestClientItem";
CREATE TRIGGER audit_evidence_request_client_item_frozen
    BEFORE UPDATE ON "AuditEvidenceRequestClientItem"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_client_item_frozen();

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security
-- ═══════════════════════════════════════════════════════════════════
GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestClientItem" TO app_user;
ALTER TABLE "AuditEvidenceRequestClientItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestClientItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestClientItem";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestClientItem"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestClientItem";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestClientItem"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestClientItem";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestClientItem"
    USING (current_setting('role') != 'app_user');
