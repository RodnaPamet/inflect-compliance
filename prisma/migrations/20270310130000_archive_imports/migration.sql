-- A ZIP archive of any size being unpacked into records (Infleqt Audit 5, ZIP
-- import), and the two purposes an archive sent in pieces has.
--
-- Additive only: a new table, a trigger on it and its row security, and two
-- CHECKs of "StoredUpload" that admit more than before. The previous version
-- runs beside it.

-- CreateTable
CREATE TABLE "ArchiveImport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "importKind" TEXT NOT NULL,
    "targetId" TEXT,
    "startedByUserId" TEXT,
    "apiKeyId" TEXT,
    "archiveFileRecordId" TEXT,
    "archiveName" TEXT NOT NULL,
    "importOptions" TEXT,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "failureCode" TEXT,
    "entryCount" INTEGER,
    "nextEntry" INTEGER NOT NULL DEFAULT 0,
    "importedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "erroredCount" INTEGER NOT NULL DEFAULT 0,
    "reportJson" TEXT,
    "lastRecordId" TEXT,
    "entryPathKey" TEXT,
    "entryStorage" TEXT,
    "faults" INTEGER NOT NULL DEFAULT 0,
    "workingUntil" TIMESTAMP(3),
    "leaseHolder" TEXT,
    "isLarge" BOOLEAN NOT NULL DEFAULT false,
    "roomShortSince" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArchiveImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArchiveImport_entryPathKey_key" ON "ArchiveImport"("entryPathKey");

-- CreateIndex
CREATE INDEX "ArchiveImport_tenantId_startedByUserId_createdAt_idx" ON "ArchiveImport"("tenantId", "startedByUserId", "createdAt");

-- CreateIndex
CREATE INDEX "ArchiveImport_status_workingUntil_idx" ON "ArchiveImport"("status", "workingUntil");

-- CreateIndex
CREATE INDEX "ArchiveImport_endedAt_idx" ON "ArchiveImport"("endedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ArchiveImport_tenantId_archiveFileRecordId_key" ON "ArchiveImport"("tenantId", "archiveFileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "ArchiveImport_tenantId_importKind_targetId_key" ON "ArchiveImport"("tenantId", "importKind", "targetId");

-- AddForeignKey
ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_startedByUserId_fkey" FOREIGN KEY ("startedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_archiveFileRecordId_tenantId_fkey" FOREIGN KEY ("archiveFileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ═══════════════════════════════════════════════════════════════════
-- What a row may say
-- ═══════════════════════════════════════════════════════════════════
-- An evidence import holds its archive, so nothing deletes the file under it,
-- and lets go of it when it ends. An assessment's archive is held by its own row.
ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_kind_shape"
    CHECK ("importKind" IN ('EVIDENCE', 'NIS2_EXTERNAL')
        AND (("importKind" = 'EVIDENCE') = ("targetId" IS NULL))
        AND (("archiveFileRecordId" IS NOT NULL) = ("importKind" = 'EVIDENCE' AND "status" IN ('WAITING', 'RUNNING'))));

ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_status_shape"
    CHECK ("status" IN ('WAITING', 'RUNNING', 'DONE', 'FAILED')
        AND (("status" IN ('WAITING', 'RUNNING')) = ("endedAt" IS NULL))
        AND (("status" = 'FAILED') = ("failureCode" IS NOT NULL))
        AND ("workingUntil" IS NULL OR "status" = 'RUNNING')
        -- An import that is done has settled every file the archive lists.
        AND ("status" <> 'DONE' OR ("entryCount" IS NOT NULL AND "nextEntry" = "entryCount")));

ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_counts"
    CHECK ("nextEntry" >= 0 AND "nextEntry" <= COALESCE("entryCount", 0)
        AND "importedCount" >= 0 AND "skippedCount" >= 0 AND "erroredCount" >= 0 AND "faults" >= 0
        AND "importedCount" + "skippedCount" + "erroredCount" <= "nextEntry");

-- An object outside its own workspace's prefix is not representable.
ALTER TABLE "ArchiveImport" ADD CONSTRAINT "ArchiveImport_entry_key_in_tenant"
    CHECK (("entryPathKey" IS NULL) = ("entryStorage" IS NULL)
        AND ("entryPathKey" IS NULL OR starts_with("entryPathKey", 'tenants/' || "tenantId" || '/')));

-- ═══════════════════════════════════════════════════════════════════
-- One way
-- ═══════════════════════════════════════════════════════════════════
-- What was asked for never changes, no count and no cursor goes back, and what
-- ended stays as it ended, but for the leftover object it may still name. The
-- options are encrypted, so a key rotation may write them again as another
-- ciphertext. The
-- starter leaves the row only with their account: the foreign key's own SET
-- NULL, which runs inside another trigger.
CREATE FUNCTION archive_import_one_way() RETURNS trigger AS $$
BEGIN
    IF (NEW."id", NEW."tenantId", NEW."importKind", NEW."targetId", NEW."apiKeyId", NEW."archiveName", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."importKind", OLD."targetId", OLD."apiKeyId", OLD."archiveName", OLD."createdAt")
       OR (NEW."importOptions" IS DISTINCT FROM OLD."importOptions"
           AND NOT (COALESCE(OLD."importOptions", '') ~ '^v[12]:' AND COALESCE(NEW."importOptions", '') ~ '^v[12]:'))
       OR (NEW."startedByUserId" IS DISTINCT FROM OLD."startedByUserId"
           AND NOT (NEW."startedByUserId" IS NULL AND pg_trigger_depth() > 1))
       OR (NEW."archiveFileRecordId" IS DISTINCT FROM OLD."archiveFileRecordId" AND NEW."archiveFileRecordId" IS NOT NULL)
       OR (OLD."entryCount" IS NOT NULL AND NEW."entryCount" IS DISTINCT FROM OLD."entryCount")
       OR NEW."nextEntry" < OLD."nextEntry" OR NEW."importedCount" < OLD."importedCount"
       OR NEW."skippedCount" < OLD."skippedCount" OR NEW."erroredCount" < OLD."erroredCount"
       OR (OLD."endedAt" IS NOT NULL
           AND ((NEW."endedAt", NEW."failureCode", NEW."nextEntry", NEW."importedCount", NEW."skippedCount", NEW."erroredCount", NEW."reportJson", NEW."lastRecordId")
                IS DISTINCT FROM
                (OLD."endedAt", OLD."failureCode", OLD."nextEntry", OLD."importedCount", OLD."skippedCount", OLD."erroredCount", OLD."reportJson", OLD."lastRecordId")
                OR (NEW."entryPathKey" IS DISTINCT FROM OLD."entryPathKey" AND NEW."entryPathKey" IS NOT NULL))) THEN
        RAISE EXCEPTION 'ARCHIVE_IMPORT_IMMUTABLE: what an import was asked for or has settled never changes'
            USING ERRCODE = 'P0001';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT (OLD."status" = 'WAITING' AND NEW."status" IN ('RUNNING', 'FAILED'))
       AND NOT (OLD."status" = 'RUNNING' AND NEW."status" IN ('DONE', 'FAILED')) THEN
        RAISE EXCEPTION 'ARCHIVE_IMPORT_ONE_WAY: an import does not move from % to %', OLD."status", NEW."status"
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER archive_import_one_way
    BEFORE UPDATE ON "ArchiveImport"
    FOR EACH ROW EXECUTE FUNCTION archive_import_one_way();

-- ═══════════════════════════════════════════════════════════════════
-- An archive sent in pieces
-- ═══════════════════════════════════════════════════════════════════
-- The whole list of purposes, not the two new ones: whichever migration writes
-- this CHECK last decides it. `tests/integration/stored-upload-purposes-check.test.ts`
-- holds it equal to `STORED_UPLOAD_PURPOSES`.
ALTER TABLE "StoredUpload" DROP CONSTRAINT "StoredUpload_purpose_known";
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_purpose_known"
    CHECK ("uploadPurpose" IN ('EVIDENCE_FILE', 'EVIDENCE_ARCHIVE', 'EVIDENCE_REPLACEMENT', 'CONTROL_EVIDENCE',
        'NIS2_EXTERNAL_FILE', 'NIS2_EXTERNAL_ARCHIVE', 'CLIENT_REQUEST_FILE', 'REQUEST_TEMPLATE_FILE'));
ALTER TABLE "StoredUpload" DROP CONSTRAINT "StoredUpload_target_named";
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_target_named"
    CHECK (("uploadPurpose" IN ('EVIDENCE_FILE', 'EVIDENCE_ARCHIVE')) = ("targetId" IS NULL));

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security
-- ═══════════════════════════════════════════════════════════════════
-- Rows are removed by the daily job, which is not `app_user`. The database's
-- default privileges grant every new table in full, so DELETE is taken back.
GRANT SELECT, INSERT, UPDATE ON "ArchiveImport" TO app_user;
REVOKE DELETE ON "ArchiveImport" FROM app_user;
ALTER TABLE "ArchiveImport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ArchiveImport" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ArchiveImport"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ArchiveImport"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ArchiveImport"
    USING (current_setting('role') != 'app_user');
