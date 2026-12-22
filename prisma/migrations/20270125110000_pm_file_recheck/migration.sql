-- Islestone module A32b: the re-check of a held file (Islestone's migration
-- 20270113120000_page_attachments, part 3, its sub-phase 4.4c, same licensor;
-- its owner decision 462), in the `pm` schema.
--
-- The write-once rule of `20270115100000_pm_files` made again to admit it: a
-- held file that is not allowed may move to CLEAN, its key from pm-held/ to
-- pm-files/, and one that could not be checked may become QUARANTINED. Nothing
-- else about a finished check changes, and an allowed file's never does.
--
-- The trigger names the function already. The previous release never writes
-- either change, so it runs beside this one as before.
--
-- And the index the nightly purge finds the held files by. `check` is an enum,
-- whose comparison is not leakproof, so under row-level security no index is
-- searched on it: the read walked every stored file of the workspace. Held
-- files are few, so the index is small.

CREATE OR REPLACE FUNCTION "pm"."stored_file_write_once"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_recheck boolean := OLD."allowedAt" IS NULL AND NEW."allowedAt" IS NULL
        AND ((OLD."check" IN ('QUARANTINED', 'UNCHECKED') AND NEW."check" = 'CLEAN')
             OR (OLD."check" = 'UNCHECKED' AND NEW."check" = 'QUARANTINED'));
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
    IF OLD."check" <> 'PENDING' AND NEW."check" IS DISTINCT FROM OLD."check" AND NOT v_recheck THEN
        RAISE EXCEPTION 'StoredFile: a finished check changes only by a re-check of a held file that is not allowed'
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
        AND NOT (((OLD."allowedAt" IS NULL AND NEW."allowedAt" IS NOT NULL) OR (v_recheck AND NEW."check" = 'CLEAN'))
                 AND position('/pm-held/' IN OLD."storageKey") > 0
                 AND NEW."storageKey" = replace(OLD."storageKey", '/pm-held/', '/pm-files/')) THEN
        RAISE EXCEPTION 'StoredFile: a key is written once (an allowance or a clean re-check moves held/ to files/)'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE INDEX "StoredFile_held_idx" ON "pm"."StoredFile"("tenantId", "id") WHERE "check" IN ('QUARANTINED', 'UNCHECKED') AND "allowedAt" IS NULL;
