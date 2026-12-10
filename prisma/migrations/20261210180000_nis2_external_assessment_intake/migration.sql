-- NIS2 external (evidence-based) gap assessment, step 1 (#6287, epic #6286).
--
-- An external assessment holds a client's evidence documents. Its files are
-- the assessment's own, kept apart from the evidence register (owner decision
-- 2 of #6286). The bytes are ordinary FileRecords, so they are scanned, stored
-- and deduplicated like every upload. Each file's text is cut into chunks
-- here, and those chunks are the only text the evaluation (step 2) reads and
-- the only text a verdict may cite.
--
-- Three new tables, tenant-scoped, RLS like every other. Chunk text and
-- section headings are encrypted by the application (Epic B manifest).

-- CreateTable
CREATE TABLE "Nis2ExternalAssessment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Nis2ExternalAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Nis2ExternalAssessmentFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "statusReason" TEXT,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "charCount" INTEGER NOT NULL DEFAULT 0,
    "extractedAt" TIMESTAMP(3),
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Nis2ExternalAssessmentFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Nis2ExternalAssessmentChunk" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "page" INTEGER,
    "sectionPath" TEXT,

    CONSTRAINT "Nis2ExternalAssessmentChunk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessment_tenantId_createdAt_idx" ON "Nis2ExternalAssessment"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Nis2ExternalAssessment_id_tenantId_key" ON "Nis2ExternalAssessment"("id", "tenantId");

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessmentFile_tenantId_assessmentId_idx" ON "Nis2ExternalAssessmentFile"("tenantId", "assessmentId");

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessmentFile_tenantId_fileRecordId_idx" ON "Nis2ExternalAssessmentFile"("tenantId", "fileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "Nis2ExternalAssessmentFile_assessmentId_fileRecordId_key" ON "Nis2ExternalAssessmentFile"("assessmentId", "fileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "Nis2ExternalAssessmentFile_id_tenantId_key" ON "Nis2ExternalAssessmentFile"("id", "tenantId");

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessmentChunk_tenantId_fileId_idx" ON "Nis2ExternalAssessmentChunk"("tenantId", "fileId");

-- CreateIndex
CREATE UNIQUE INDEX "Nis2ExternalAssessmentChunk_fileId_position_key" ON "Nis2ExternalAssessmentChunk"("fileId", "position");

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessment" ADD CONSTRAINT "Nis2ExternalAssessment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_assessmentId_tenantId_fkey" FOREIGN KEY ("assessmentId", "tenantId") REFERENCES "Nis2ExternalAssessment"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentChunk" ADD CONSTRAINT "Nis2ExternalAssessmentChunk_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentChunk" ADD CONSTRAINT "Nis2ExternalAssessmentChunk_fileId_tenantId_fkey" FOREIGN KEY ("fileId", "tenantId") REFERENCES "Nis2ExternalAssessmentFile"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The file's reading state is a closed set: a state the code does not know
-- would read as neither ready nor failed.
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_status_check"
    CHECK ("status" IN ('PENDING', 'READY', 'UNREADABLE', 'WITHHELD', 'FAILED'));
-- Every state but PENDING and READY names its reason, and those two name none.
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_reason_check"
    CHECK (("status" IN ('PENDING', 'READY')) = ("statusReason" IS NULL));
-- READY means text was stored: zero chunks is never a read file.
ALTER TABLE "Nis2ExternalAssessmentFile" ADD CONSTRAINT "Nis2ExternalAssessmentFile_ready_has_text"
    CHECK ("status" <> 'READY' OR ("chunkCount" > 0 AND "charCount" > 0));
ALTER TABLE "Nis2ExternalAssessmentChunk" ADD CONSTRAINT "Nis2ExternalAssessmentChunk_kind_check"
    CHECK ("kind" IN ('text', 'table') AND "position" >= 0);

-- Explicit grants, as the recent migrations write them: default privileges
-- are set by whichever role ran them, which is not every environment's
-- migrating role.
GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalAssessment" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalAssessmentFile" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalAssessmentChunk" TO app_user;

ALTER TABLE "Nis2ExternalAssessment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalAssessment" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalAssessment";
CREATE POLICY tenant_isolation ON "Nis2ExternalAssessment"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalAssessment";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalAssessment"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalAssessment";
CREATE POLICY superuser_bypass ON "Nis2ExternalAssessment"
    USING (current_setting('role') != 'app_user');

ALTER TABLE "Nis2ExternalAssessmentFile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalAssessmentFile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalAssessmentFile";
CREATE POLICY tenant_isolation ON "Nis2ExternalAssessmentFile"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalAssessmentFile";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalAssessmentFile"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalAssessmentFile";
CREATE POLICY superuser_bypass ON "Nis2ExternalAssessmentFile"
    USING (current_setting('role') != 'app_user');

ALTER TABLE "Nis2ExternalAssessmentChunk" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalAssessmentChunk" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalAssessmentChunk";
CREATE POLICY tenant_isolation ON "Nis2ExternalAssessmentChunk"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalAssessmentChunk";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalAssessmentChunk"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalAssessmentChunk";
CREATE POLICY superuser_bypass ON "Nis2ExternalAssessmentChunk"
    USING (current_setting('role') != 'app_user');

