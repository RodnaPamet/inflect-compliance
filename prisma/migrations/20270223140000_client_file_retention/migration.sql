-- Infleqt Audit, owner decision 24: a partner or manager sets, per client
-- workspace, how many years after the upload the client's files are deleted.
--
-- Additive: every new column is nullable, no stored value changes, and the two
-- replaced constraints and functions admit every row they admitted before.

-- The period. NULL = none, and nothing is deleted.
ALTER TABLE "TenantSecuritySettings" ADD COLUMN "clientFileRetentionYears" INTEGER;
ALTER TABLE "TenantSecuritySettings" ADD CONSTRAINT "TenantSecuritySettings_client_file_retention_years"
    CHECK ("clientFileRetentionYears" IS NULL OR "clientFileRetentionYears" BETWEEN 1 AND 15);

-- Who decided an Evidence row's retention date, so the period never overwrites
-- a date a person set or cleared by hand.
ALTER TABLE "Evidence" ADD COLUMN "retentionSetBy" TEXT;
ALTER TABLE "Evidence" ADD CONSTRAINT "Evidence_retention_set_by_known"
    CHECK ("retentionSetBy" IS NULL OR "retentionSetBy" IN ('PERSON', 'CLIENT_PERIOD'));

-- The trace a file deleted under the period leaves on its request: its name
-- and when. The row stops naming the file record, so the bytes can go.
ALTER TABLE "AuditEvidenceRequestClientItem"
    ADD COLUMN "deletedFileName" TEXT,
    ADD COLUMN "fileDeletedAt" TIMESTAMP(3);
ALTER TABLE "AuditEvidenceRequestClientItem" DROP CONSTRAINT "AuditEvidenceRequestClientItem_kind_shape";
ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_kind_shape"
    CHECK (("kind" = 'FILE' AND "webAddress" IS NULL
            AND ("fileRecordId" IS NULL) = ("fileDeletedAt" IS NOT NULL)
            AND ("deletedFileName" IS NULL) = ("fileDeletedAt" IS NULL))
        OR ("kind" = 'LINK' AND "webAddress" IS NOT NULL AND "fileRecordId" IS NULL
            AND "fileDeletedAt" IS NULL AND "deletedFileName" IS NULL));

ALTER TABLE "AuditEvidenceRequestTemplate"
    ALTER COLUMN "fileRecordId" DROP NOT NULL,
    ADD COLUMN "deletedFileName" TEXT,
    ADD COLUMN "fileDeletedAt" TIMESTAMP(3);
ALTER TABLE "AuditEvidenceRequestTemplate" ADD CONSTRAINT "AuditEvidenceRequestTemplate_file_shape"
    CHECK (("fileRecordId" IS NULL) = ("fileDeletedAt" IS NOT NULL)
       AND ("deletedFileName" IS NULL) = ("fileDeletedAt" IS NULL));

-- What an item holds never changes, as before (20261219130000), with one more
-- admitted write: its file goes, once, leaving the name and the time. An item
-- whose Evidence is still in the register keeps its file.
CREATE OR REPLACE FUNCTION audit_evidence_request_client_item_frozen() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
       OR NEW."kind" IS DISTINCT FROM OLD."kind"
       OR (NEW."fileRecordId" IS DISTINCT FROM OLD."fileRecordId"
           AND NOT (NEW."fileRecordId" IS NULL AND NEW."fileDeletedAt" IS NOT NULL AND NEW."promotedEvidenceId" IS NULL))
       OR (OLD."fileDeletedAt" IS NOT NULL
           AND (NEW."fileDeletedAt" IS DISTINCT FROM OLD."fileDeletedAt"
                OR NEW."deletedFileName" IS DISTINCT FROM OLD."deletedFileName"))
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
    IF NEW."itemDescription" IS DISTINCT FROM OLD."itemDescription"
       AND (OLD."promotedAt" IS NOT NULL OR NEW."promotedAt" IS NOT NULL)
       -- COALESCE: a NULL on either side is no re-wrap, and must not read as one.
       AND NOT COALESCE(OLD."itemDescription" ~ '^v[12]:' AND NEW."itemDescription" ~ '^v2:', false) THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIPTION_FROZEN: an item''s description is not changed once it is in the register'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A template is added or removed, never edited; its file goes, once, as an
-- item's does. `app_user` still holds no UPDATE: only the daily job does it.
CREATE OR REPLACE FUNCTION audit_evidence_request_template_frozen() RETURNS trigger AS $$
BEGIN
    IF OLD."fileDeletedAt" IS NULL AND NEW."fileDeletedAt" IS NOT NULL AND NEW."fileRecordId" IS NULL
       AND NEW."id" = OLD."id"
       AND NEW."tenantId" = OLD."tenantId"
       AND NEW."requestId" = OLD."requestId"
       AND NEW."addedByUserId" = OLD."addedByUserId"
       AND NEW."createdAt" = OLD."createdAt" THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'EVIDENCE_REQUEST_TEMPLATE_IMMUTABLE: a template is added or removed, never changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
