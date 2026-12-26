-- One file being sent in pieces (Infleqt Audit 5, uploads of any size).
--
-- Additive only: a new table, a trigger on it and its row security. No existing
-- table, column or value changes, so the previous version runs beside it.

-- CreateTable
CREATE TABLE "StoredUpload" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "uploadedByUserId" TEXT,
    "uploadPurpose" TEXT NOT NULL,
    "targetId" TEXT,
    "uploadDetails" TEXT,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" DOUBLE PRECISION NOT NULL,
    "fileModifiedAt" TIMESTAMP(3),
    "partSizeBytes" INTEGER NOT NULL,
    "partCount" INTEGER NOT NULL,
    "pathKey" TEXT NOT NULL,
    "storageProvider" TEXT NOT NULL,
    "storeUploadRef" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resultRecordId" TEXT,
    "resultKind" TEXT,
    "failureCode" TEXT,
    "receivedAt" TIMESTAMP(3),
    "finishingUntil" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "storeClearedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoredUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StoredUpload_pathKey_key" ON "StoredUpload"("pathKey");

-- CreateIndex
CREATE INDEX "StoredUpload_tenantId_uploadedByUserId_status_idx" ON "StoredUpload"("tenantId", "uploadedByUserId", "status");

-- CreateIndex
CREATE INDEX "StoredUpload_tenantId_status_idx" ON "StoredUpload"("tenantId", "status");

-- CreateIndex
CREATE INDEX "StoredUpload_status_expiresAt_idx" ON "StoredUpload"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "StoredUpload_storeClearedAt_endedAt_idx" ON "StoredUpload"("storeClearedAt", "endedAt");

-- AddForeignKey
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: the row outlives its sender, because it is all that names the
-- bytes at the store. Without a sender it is ended, cleared and deleted
-- (`removeUploadsWithoutSender`).
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- What a row may say
-- ═══════════════════════════════════════════════════════════════════
-- Text with a CHECK rather than an enum: a later purpose (a client's request
-- file, a request template) widens the list in one migration, and a version
-- that does not know it still reads the table.
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_purpose_known"
    CHECK ("uploadPurpose" IN ('EVIDENCE_FILE', 'EVIDENCE_REPLACEMENT', 'CONTROL_EVIDENCE', 'NIS2_EXTERNAL_FILE'));
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_target_named"
    CHECK (("uploadPurpose" = 'EVIDENCE_FILE') = ("targetId" IS NULL));

-- The bound also refuses NaN and Infinity, as on "FileRecord".
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_sizes"
    CHECK ("sizeBytes" >= 1 AND "sizeBytes" <= 9007199254740991 AND "sizeBytes" = floor("sizeBytes")
        AND "partSizeBytes" >= 1 AND "partCount" BETWEEN 1 AND 10000
        AND "partCount" = ceil("sizeBytes" / "partSizeBytes"));

-- An object outside its own workspace's prefix is not representable.
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_key_in_tenant"
    CHECK (starts_with("pathKey", 'tenants/' || "tenantId" || '/'));

ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_status_shape"
    CHECK ("status" IN ('OPEN', 'RECEIVED', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED')
        AND (("status" IN ('OPEN', 'RECEIVED')) = ("endedAt" IS NULL))
        AND ("status" NOT IN ('RECEIVED', 'DONE') OR "receivedAt" IS NOT NULL)
        AND (("status" = 'DONE') = ("resultRecordId" IS NOT NULL))
        AND (("status" = 'DONE') = ("resultKind" IS NOT NULL))
        AND ("resultKind" IS NULL OR "resultKind" IN ('CREATED', 'REPLACED', 'DUPLICATE'))
        AND (("status" = 'FAILED') = ("failureCode" IS NOT NULL))
        AND ("storeClearedAt" IS NULL OR "endedAt" IS NOT NULL)
        AND ("finishingUntil" IS NULL OR "status" = 'RECEIVED'));

-- ═══════════════════════════════════════════════════════════════════
-- One way
-- ═══════════════════════════════════════════════════════════════════
-- What was declared never changes, the status only moves forward, and what a
-- step stamped stays. The sender leaves the row only with their account: the
-- foreign key's own SET NULL, which runs inside another trigger. `uploadDetails` is ciphertext: only the key-rotation
-- sweeps' re-wrap is admitted (`v1:` as well as `v2:`, as elsewhere).
CREATE FUNCTION stored_upload_one_way() RETURNS trigger AS $$
BEGIN
    IF (NEW."id", NEW."tenantId", NEW."uploadPurpose", NEW."targetId", NEW."originalName", NEW."mimeType",
        NEW."sizeBytes", NEW."fileModifiedAt", NEW."partSizeBytes", NEW."partCount", NEW."pathKey", NEW."storageProvider", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."uploadPurpose", OLD."targetId", OLD."originalName", OLD."mimeType",
        OLD."sizeBytes", OLD."fileModifiedAt", OLD."partSizeBytes", OLD."partCount", OLD."pathKey", OLD."storageProvider", OLD."createdAt")
       OR (NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
           AND NOT (NEW."uploadedByUserId" IS NULL AND pg_trigger_depth() > 1))
       OR (NEW."uploadDetails" IS DISTINCT FROM OLD."uploadDetails"
           AND NOT (COALESCE(OLD."uploadDetails", '') ~ '^v[12]:' AND COALESCE(NEW."uploadDetails", '') ~ '^v[12]:'))
       OR (OLD."storeUploadRef" IS NOT NULL AND NEW."storeUploadRef" IS DISTINCT FROM OLD."storeUploadRef")
       OR (OLD."receivedAt" IS NOT NULL AND NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt")
       OR (OLD."storeClearedAt" IS NOT NULL AND NEW."storeClearedAt" IS DISTINCT FROM OLD."storeClearedAt")
       OR (OLD."status" <> 'OPEN' AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt")
       OR (OLD."endedAt" IS NOT NULL AND (NEW."endedAt", NEW."resultRecordId", NEW."resultKind", NEW."failureCode")
           IS DISTINCT FROM (OLD."endedAt", OLD."resultRecordId", OLD."resultKind", OLD."failureCode")) THEN
        RAISE EXCEPTION 'STORED_UPLOAD_IMMUTABLE: what an upload declared or a step recorded never changes'
            USING ERRCODE = 'P0001';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT (OLD."status" = 'OPEN' AND NEW."status" IN ('RECEIVED', 'FAILED', 'CANCELLED', 'EXPIRED'))
       AND NOT (OLD."status" = 'RECEIVED' AND NEW."status" IN ('DONE', 'FAILED')) THEN
        RAISE EXCEPTION 'STORED_UPLOAD_ONE_WAY: an upload does not move from % to %', OLD."status", NEW."status"
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stored_upload_one_way
    BEFORE UPDATE ON "StoredUpload"
    FOR EACH ROW EXECUTE FUNCTION stored_upload_one_way();

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security
-- ═══════════════════════════════════════════════════════════════════
-- Rows are removed by the daily job, which is not `app_user`. The database's
-- default privileges grant every new table in full, so DELETE is taken back.
GRANT SELECT, INSERT, UPDATE ON "StoredUpload" TO app_user;
REVOKE DELETE ON "StoredUpload" FROM app_user;
ALTER TABLE "StoredUpload" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StoredUpload" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "StoredUpload"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "StoredUpload"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "StoredUpload"
    USING (current_setting('role') != 'app_user');
