-- A project module file may move from the server's disk to the bucket.
--
-- `StoredFile.provider` never changed, because a request must not say where a
-- file's bytes are. Moving production's files to a bucket (owner decision,
-- 2026-12-26) changes exactly that, once per row: `scripts/files-to-bucket.ts`
-- sets it after it has read the bucket's copy back and matched the size and the
-- SHA-256 the row holds.
--
-- So the trigger now admits one change of `provider`: LOCAL to S3, on a row that
-- has its key, with every other column as it was, and never as `app_user`, the
-- role every request runs as. S3 to LOCAL stays refused: the disk copy is
-- removed later. The rest of the function is unchanged
-- (20270125110000_pm_file_recheck).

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
        OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId" THEN
        RAISE EXCEPTION 'StoredFile: a file''s identity, bytes and provider never change'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."provider" IS DISTINCT FROM OLD."provider" AND NOT (
        OLD."provider" = 'LOCAL' AND NEW."provider" = 'S3'
        AND OLD."storageKey" IS NOT NULL
        AND current_user <> 'app_user'
        AND (to_jsonb(NEW) - 'provider') = (to_jsonb(OLD) - 'provider')
    ) THEN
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
