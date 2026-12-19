-- Infleqt Audit 4Um (#6456; owner decisions 152-155): a description on each
-- item a client adds to an evidence request, upload or web link alike.
--
-- `itemDescription` is ciphertext (the encryption manifest), up to 500
-- characters of sanitised text, checked by the usecase: a CHECK on the length
-- would read the ciphertext. It is named for this model alone because the
-- manifest is keyed by field name and `description` is a plaintext column on
-- other models.
ALTER TABLE "AuditEvidenceRequestClientItem" ADD COLUMN "itemDescription" TEXT;

-- What an item holds, who added it and when never change; a promotion is
-- stamped once. The description is the one exception (decision 153): its
-- adder may change it while the item is not in the register. Once promoted it
-- is frozen too, apart from the key-rotation sweeps' re-wrap of ciphertext,
-- which they do with a raw UPDATE (`webAddress` is left out for the same
-- reason: no code path writes it after the insert). Who may change it is the
-- usecase's rule; the database holds when.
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
