-- NIS2 external assessment, step 1b: ZIP intake (#6294, epic #6286).
--
-- A client's evidence often arrives as one ZIP of a folder. The archive is
-- stored and virus-scanned like any upload, then unpacked by the
-- `nis2-external-unpack` job: each entry goes through the same checks as a
-- file uploaded on its own and becomes one Nis2ExternalAssessmentFile. This
-- row records the archive and what became of every entry, by name.
--
-- One new table, tenant-scoped, RLS like every other. No existing table is
-- changed, so an image without this migration's code runs unchanged.

-- CreateTable
CREATE TABLE "Nis2ExternalAssessmentArchive" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "statusReason" TEXT,
    "entryCount" INTEGER NOT NULL DEFAULT 0,
    "addedCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "refusedCount" INTEGER NOT NULL DEFAULT 0,
    "entriesJson" TEXT,
    "uploadedById" TEXT,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Nis2ExternalAssessmentArchive_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessmentArchive_tenantId_assessmentId_idx" ON "Nis2ExternalAssessmentArchive"("tenantId", "assessmentId");

-- CreateIndex
CREATE INDEX "Nis2ExternalAssessmentArchive_tenantId_fileRecordId_idx" ON "Nis2ExternalAssessmentArchive"("tenantId", "fileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "Nis2ExternalAssessmentArchive_id_tenantId_key" ON "Nis2ExternalAssessmentArchive"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_assessmentId_tenantId_fkey" FOREIGN KEY ("assessmentId", "tenantId") REFERENCES "Nis2ExternalAssessment"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The unpacking state is a closed set, FAILED names its reason and the
-- others none, and the counts are never negative and never exceed the
-- entries read.
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_status_check"
    CHECK ("status" IN ('PENDING', 'UNPACKED', 'FAILED'));
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_reason_check"
    CHECK (("status" = 'FAILED') = ("statusReason" IS NOT NULL));
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_counts_check"
    CHECK ("entryCount" >= 0 AND "addedCount" >= 0 AND "duplicateCount" >= 0 AND "refusedCount" >= 0
           AND "addedCount" + "duplicateCount" + "refusedCount" <= "entryCount");
-- Zero is never complete: an UNPACKED archive gave at least one usable entry.
ALTER TABLE "Nis2ExternalAssessmentArchive" ADD CONSTRAINT "Nis2ExternalAssessmentArchive_unpacked_has_entries"
    CHECK ("status" <> 'UNPACKED' OR "addedCount" + "duplicateCount" > 0);

GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalAssessmentArchive" TO app_user;

ALTER TABLE "Nis2ExternalAssessmentArchive" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalAssessmentArchive" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalAssessmentArchive";
CREATE POLICY tenant_isolation ON "Nis2ExternalAssessmentArchive"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalAssessmentArchive";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalAssessmentArchive"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalAssessmentArchive";
CREATE POLICY superuser_bypass ON "Nis2ExternalAssessmentArchive"
    USING (current_setting('role') != 'app_user');
