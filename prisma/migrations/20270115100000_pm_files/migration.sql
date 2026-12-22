-- Islestone module A31a: files (module map; Islestone's migrations
-- 20270109120000_file_enums and 20270109120100_files, its sub-phase 4.4a, same
-- licensor; its ADR 0017), in the `pm` schema.
--
-- 1) Prisma's DDL: the four enums, StoredFile, Attachment (work items and their
--    comments), FileUpload, TenantFileUsage, TenantFileSettings and
--    StoredFileRemoval.
-- 2) What Prisma cannot declare: the CHECKs (the parent's columns per kind, the
--    storage key derived from the row, the check's outcome columns, the
--    allowance all-or-none, the names held to a ciphertext shape, the counters
--    and limits).
-- 3) `pm.stored_file_write_once`: the key, hash, type and byte count are
--    written once; an allowance's one move from pm-held/ to pm-files/ passes,
--    and so do the key rotations' re-wraps of the encrypted names.
-- 4) `pm.stored_file_removal_record`: every deleted stored file's objects are
--    queued in StoredFileRemoval by an AFTER DELETE trigger, SECURITY DEFINER,
--    so a cascade records them too.
-- 5) Grants and row-level security with the module-visibility policy. app_user
--    never deletes the usage or the settings row and holds only SELECT and
--    DELETE on the removal queue.
--
-- The previous release reads none of these tables. Each construct has a
-- catalogue test (tests/integration/pm-files.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."FileStore" AS ENUM ('LOCAL', 'S3');

-- CreateEnum
CREATE TYPE "pm"."FileCheck" AS ENUM ('PENDING', 'CLEAN', 'QUARANTINED', 'UNCHECKED');

-- CreateEnum
CREATE TYPE "pm"."AttachmentParent" AS ENUM ('WORK_ITEM', 'COMMENT');

-- CreateEnum
CREATE TYPE "pm"."FileUploadFailure" AS ENUM ('TOO_LARGE', 'LIMIT_REACHED', 'TYPE_REFUSED', 'PARENT_GONE', 'QUARANTINED', 'UNCHECKED');

-- CreateTable
CREATE TABLE "pm"."StoredFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storageKey" TEXT,
    "provider" "pm"."FileStore" NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT,
    "byteCount" BIGINT NOT NULL,
    "sha256" TEXT,
    "check" "pm"."FileCheck" NOT NULL DEFAULT 'PENDING',
    "checkEngine" TEXT,
    "checkedAt" TIMESTAMP(3),
    "checkAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextCheckAt" TIMESTAMP(3),
    "allowedAt" TIMESTAMP(3),
    "allowedByUserId" TEXT,
    "allowReason" TEXT,
    "thumbnailKey" TEXT,
    "previewKey" TEXT,
    "imageWidth" INTEGER,
    "imageHeight" INTEGER,
    "uploadedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."Attachment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storedFileId" TEXT NOT NULL,
    "parent" "pm"."AttachmentParent" NOT NULL,
    "workItemId" TEXT NOT NULL,
    "commentId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "deletionId" TEXT,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."FileUpload" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "parent" "pm"."AttachmentParent" NOT NULL,
    "workItemId" TEXT NOT NULL,
    "commentId" TEXT,
    "fileName" TEXT NOT NULL,
    "byteCount" BIGINT NOT NULL,
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "storedFileId" TEXT,
    "failure" "pm"."FileUploadFailure",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileUpload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."TenantFileUsage" (
    "tenantId" TEXT NOT NULL,
    "byteCount" BIGINT NOT NULL DEFAULT 0,
    "reservedByteCount" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantFileUsage_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "pm"."TenantFileSettings" (
    "tenantId" TEXT NOT NULL,
    "maxFileBytes" BIGINT,
    "maxWorkspaceBytes" BIGINT,
    "attachmentsOn" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantFileSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "pm"."StoredFileRemoval" (
    "id" BIGSERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "provider" "pm"."FileStore" NOT NULL,
    "enqueuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredFileRemoval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoredFile_tenantId_check_nextCheckAt_idx" ON "pm"."StoredFile"("tenantId", "check", "nextCheckAt");

-- CreateIndex
CREATE INDEX "StoredFile_tenantId_uploadedByUserId_idx" ON "pm"."StoredFile"("tenantId", "uploadedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFile_id_tenantId_key" ON "pm"."StoredFile"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFile_tenantId_storageKey_key" ON "pm"."StoredFile"("tenantId", "storageKey");

-- CreateIndex
CREATE INDEX "Attachment_tenantId_workItemId_createdAt_idx" ON "pm"."Attachment"("tenantId", "workItemId", "createdAt");

-- CreateIndex
CREATE INDEX "Attachment_tenantId_commentId_idx" ON "pm"."Attachment"("tenantId", "commentId");

-- CreateIndex
CREATE INDEX "Attachment_tenantId_storedFileId_idx" ON "pm"."Attachment"("tenantId", "storedFileId");

-- CreateIndex
CREATE INDEX "Attachment_tenantId_deletedAt_idx" ON "pm"."Attachment"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_storedFileId_idx" ON "pm"."FileUpload"("tenantId", "storedFileId");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_uploadedByUserId_idx" ON "pm"."FileUpload"("tenantId", "uploadedByUserId");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_workItemId_idx" ON "pm"."FileUpload"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_expiresAt_idx" ON "pm"."FileUpload"("tenantId", "expiresAt");

-- CreateIndex
CREATE INDEX "StoredFileRemoval_tenantId_id_idx" ON "pm"."StoredFileRemoval"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_storedFileId_tenantId_fkey" FOREIGN KEY ("storedFileId", "tenantId") REFERENCES "pm"."StoredFile"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_commentId_workItemId_tenantId_fkey" FOREIGN KEY ("commentId", "workItemId", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_storedFileId_tenantId_fkey" FOREIGN KEY ("storedFileId", "tenantId") REFERENCES "pm"."StoredFile"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."TenantFileUsage" ADD CONSTRAINT "TenantFileUsage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TenantFileSettings" ADD CONSTRAINT "TenantFileSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A stored file's bytes: at least one (an empty upload makes no file).
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_byte_count_positive" CHECK ("byteCount" > 0);
-- The hash is hex SHA-256.
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_sha256_hex"
    CHECK ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$');
-- PENDING has no outcome yet; every other check has all of it.
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_check_outcome" CHECK (
    ("check" = 'PENDING' AND "storageKey" IS NULL AND "sha256" IS NULL AND "contentType" IS NULL
        AND "checkEngine" IS NULL AND "checkedAt" IS NULL)
    OR ("check" <> 'PENDING' AND "storageKey" IS NOT NULL AND "sha256" IS NOT NULL AND "contentType" IS NOT NULL
        AND "checkEngine" IS NOT NULL AND "checkedAt" IS NOT NULL AND "nextCheckAt" IS NULL)
);
-- The key is derived from the row and names nothing a person typed:
-- tenants/<tenantId>/pm-files/<yyyy>/<mm>/<id> for a CLEAN or allowed file, the
-- same under pm-held/ for a QUARANTINED or UNCHECKED one (decisions 462, 463).
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_storage_key_derived" CHECK (
    "storageKey" IS NULL
    OR "storageKey" = 'tenants/' || "tenantId"
        || CASE WHEN "check" = 'CLEAN' OR "allowedAt" IS NOT NULL THEN '/pm-files/' ELSE '/pm-held/' END
        || to_char("createdAt", 'YYYY/MM') || '/' || "id"
);
-- An allowance: all three or none, and only of a held file.
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_allowance_whole" CHECK (
    ("allowedAt" IS NULL AND "allowedByUserId" IS NULL AND "allowReason" IS NULL)
    OR ("allowedAt" IS NOT NULL AND "allowedByUserId" IS NOT NULL AND "allowReason" IS NOT NULL
        AND "check" IN ('QUARANTINED', 'UNCHECKED'))
);
-- The names are personal data (a file can name a person): only ever stored as
-- the encryption extension's envelope, never in plaintext.
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_file_name_ciphertext" CHECK ("fileName" ~ '^v[12]:');
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_allow_reason_ciphertext"
    CHECK ("allowReason" IS NULL OR "allowReason" ~ '^v[12]:');
-- Derived objects only for a CLEAN file, under the pm-derived/ prefix.
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_derived_clean_only" CHECK (
    ("thumbnailKey" IS NULL AND "previewKey" IS NULL AND "imageWidth" IS NULL AND "imageHeight" IS NULL)
    OR "check" = 'CLEAN'
);
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_derived_keys" CHECK (
    ("thumbnailKey" IS NULL OR starts_with("thumbnailKey", 'tenants/' || "tenantId" || '/pm-derived/'))
    AND ("previewKey" IS NULL OR starts_with("previewKey", 'tenants/' || "tenantId" || '/pm-derived/'))
);
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_image_dimensions" CHECK (
    ("imageWidth" IS NULL OR "imageWidth" > 0) AND ("imageHeight" IS NULL OR "imageHeight" > 0)
);
ALTER TABLE "pm"."StoredFile" ADD CONSTRAINT "StoredFile_check_attempts" CHECK ("checkAttempts" BETWEEN 0 AND 100);

-- An attachment's parent. A comment's attachment also names the comment's
-- item, so the key (commentId, workItemId, tenantId) holds it to its comment.
-- Pages, canvases and intake requests are later parents (A32).
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "commentId" IS NULL)
    OR ("parent" = 'COMMENT' AND "commentId" IS NOT NULL)
);
-- A soft delete names its group.
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_deletion_group" CHECK (("deletedAt" IS NULL) = ("deletionId" IS NULL));

-- An upload's intended parent. A comment's file goes up before the comment is
-- sent, so a COMMENT upload names no comment until then.
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_parent_columns" CHECK ("parent" = 'COMMENT' OR "commentId" IS NULL);
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_byte_count_positive" CHECK ("byteCount" > 0);
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_file_name_ciphertext" CHECK ("fileName" ~ '^v[12]:');
-- A refused upload made no file; a held one (QUARANTINED, UNCHECKED) names
-- the file the check held, so its uploader can be told which.
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_failure_or_file" CHECK (
    "failure" IS NULL
    OR ("failure" IN ('QUARANTINED', 'UNCHECKED') AND "storedFileId" IS NOT NULL)
    OR ("failure" NOT IN ('QUARANTINED', 'UNCHECKED') AND "storedFileId" IS NULL)
);

-- The counters never go below zero.
ALTER TABLE "pm"."TenantFileUsage" ADD CONSTRAINT "TenantFileUsage_counts_non_negative"
    CHECK ("byteCount" >= 0 AND "reservedByteCount" >= 0);

-- A workspace's limits: positive, and the per-file one within the total. The
-- deployment's ceilings are read at write time by the usecase (they live in
-- the environment, which a CHECK cannot read); a ceiling lowered later wins at
-- read time (decision 453).
ALTER TABLE "pm"."TenantFileSettings" ADD CONSTRAINT "TenantFileSettings_limits_positive"
    CHECK (("maxFileBytes" IS NULL OR "maxFileBytes" > 0) AND ("maxWorkspaceBytes" IS NULL OR "maxWorkspaceBytes" > 0));
ALTER TABLE "pm"."TenantFileSettings" ADD CONSTRAINT "TenantFileSettings_file_within_total"
    CHECK ("maxFileBytes" IS NULL OR "maxWorkspaceBytes" IS NULL OR "maxFileBytes" <= "maxWorkspaceBytes");
ALTER TABLE "pm"."TenantFileSettings" ADD CONSTRAINT "TenantFileSettings_version_positive" CHECK ("version" >= 1);

-- ─── 3) Write-once ─────────────────────────────────────────────────
--
-- What a file IS never changes once known: its bytes (count and hash), its
-- detected type, its key, its provider, who uploaded it, its id and time (the
-- key is derived from them). The check leaves PENDING once and never moves
-- again; an allowance is one-way. The one move of a key is an allowance's
-- held/ → files/ (the CHECK above derives both). The encrypted names are not
-- watched, so the key rotations' re-wrap passes.
CREATE OR REPLACE FUNCTION "pm"."stored_file_write_once"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
        OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
        OR NEW."byteCount" IS DISTINCT FROM OLD."byteCount"
        OR NEW."provider" IS DISTINCT FROM OLD."provider"
        OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId" THEN
        RAISE EXCEPTION 'StoredFile: a file''s identity, bytes and provider never change'
            USING ERRCODE = 'check_violation';
    END IF;
    IF (OLD."sha256" IS NOT NULL AND NEW."sha256" IS DISTINCT FROM OLD."sha256")
        OR (OLD."contentType" IS NOT NULL AND NEW."contentType" IS DISTINCT FROM OLD."contentType") THEN
        RAISE EXCEPTION 'StoredFile: the hash and the detected type are written once'
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."check" <> 'PENDING' AND NEW."check" IS DISTINCT FROM OLD."check" THEN
        RAISE EXCEPTION 'StoredFile: a finished check never changes'
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."allowedAt" IS NOT NULL AND (
        NEW."allowedAt" IS DISTINCT FROM OLD."allowedAt"
        OR NEW."allowedByUserId" IS DISTINCT FROM OLD."allowedByUserId"
        OR NEW."allowReason" IS NULL
    ) THEN
        RAISE EXCEPTION 'StoredFile: an allowance is never changed or taken back'
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."storageKey" IS NOT NULL AND NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
        AND NOT (OLD."allowedAt" IS NULL AND NEW."allowedAt" IS NOT NULL
                 AND position('/pm-held/' IN OLD."storageKey") > 0
                 AND NEW."storageKey" = replace(OLD."storageKey", '/pm-held/', '/pm-files/')) THEN
        RAISE EXCEPTION 'StoredFile: a key is written once (an allowance moves held/ to files/)'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER stored_file_write_once
    BEFORE UPDATE ON "pm"."StoredFile"
    FOR EACH ROW EXECUTE FUNCTION "pm"."stored_file_write_once"();

-- ─── 4) The removal queue ─────────────────────────────────────────
--
-- Written only here: every path that deletes a stored file, a cascade
-- included, records its objects, one row per key. A PENDING file has no key
-- yet, but its check may have written the object before a crash: both keys
-- its row derives (files/ and held/) are recorded, and deleting one that does
-- not exist is a no-op for the drain. DEFINER with a pinned search_path, as
-- `pm.work_item_transition_record`: the insert runs as the function's owner, so
-- app_user needs no INSERT on the queue.
CREATE OR REPLACE FUNCTION "pm"."stored_file_removal_record"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    stem TEXT := 'tenants/' || OLD."tenantId";
    tail TEXT := to_char(OLD."createdAt", 'YYYY/MM') || '/' || OLD."id";
BEGIN
    INSERT INTO "pm"."StoredFileRemoval" ("tenantId", "storageKey", "provider", "enqueuedAt")
    SELECT OLD."tenantId", k, OLD."provider", clock_timestamp() AT TIME ZONE 'UTC'
    FROM unnest(
        CASE WHEN OLD."storageKey" IS NOT NULL THEN ARRAY[OLD."storageKey"]
             ELSE ARRAY[stem || '/pm-files/' || tail, stem || '/pm-held/' || tail] END
        || ARRAY[OLD."thumbnailKey", OLD."previewKey"]
    ) AS k
    WHERE k IS NOT NULL;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."stored_file_removal_record"() FROM PUBLIC;

CREATE TRIGGER stored_file_removal_record
    AFTER DELETE ON "pm"."StoredFile"
    FOR EACH ROW EXECUTE FUNCTION "pm"."stored_file_removal_record"();

-- ─── 5) Grants ────────────────────────────────────────────────────
-- The REVOKEs are explicit: the schema's default privileges may grant more.
-- The counter and the settings row are never deleted by a request, and only
-- the trigger writes the queue.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."StoredFile", "pm"."Attachment", "pm"."FileUpload" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantFileUsage", "pm"."TenantFileSettings" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."TenantFileUsage", "pm"."TenantFileSettings" FROM app_user;
        GRANT SELECT, DELETE ON "pm"."StoredFileRemoval" TO app_user;
        REVOKE INSERT, UPDATE, TRUNCATE ON "pm"."StoredFileRemoval" FROM app_user;
        REVOKE ALL ON SEQUENCE "pm"."StoredFileRemoval_id_seq" FROM app_user;
    END IF;
END
$$;

-- ─── 6) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['StoredFile', 'Attachment', 'FileUpload', 'TenantFileUsage', 'TenantFileSettings', 'StoredFileRemoval']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
