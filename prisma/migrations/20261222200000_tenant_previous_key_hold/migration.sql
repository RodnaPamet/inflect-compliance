-- A workspace's previous data key is kept until nothing can be sealed under it.
--
-- A rotation puts a new data key on the row and keeps the one it replaced in
-- "previousEncryptedDek" while a job moves every value to the new key. Other
-- processes hold the data key in memory and learn of the rotation later, so a
-- value can still be sealed under the previous key after the job has passed its
-- row. The previous key therefore stays for a fixed time, counted from the
-- rotation, and the job drops it only after that time and after reading every
-- value back under the new key alone. The rules are held here because more than
-- one build runs during a deploy.

-- ─── 1. When the rotation happened, and how long its key is kept ────

ALTER TABLE "Tenant" ADD COLUMN "dekRotatedAt" TIMESTAMP(3);

UPDATE "Tenant"
   SET "dekRotatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
 WHERE "previousEncryptedDek" IS NOT NULL;

-- The one definition. The rotation job reads it too.
CREATE FUNCTION tenant_previous_key_hold() RETURNS interval
LANGUAGE sql IMMUTABLE AS $$ SELECT interval '24 hours' $$;

-- ─── 2. The two key columns ─────────────────────────────────────────
--
-- A rotation stamps its time. The previous key is not dropped before the hold
-- is over. While a rotation is open the current key changes only together with
-- the previous one: that is a master-key rotation re-wrapping both. A re-wrap
-- of the current key alone was read before the rotation, and would put the
-- replaced key back.

CREATE FUNCTION tenant_data_key_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    now_utc timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."previousEncryptedDek" IS NOT NULL THEN
            NEW."dekRotatedAt" := COALESCE(NEW."dekRotatedAt", now_utc);
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."previousEncryptedDek" IS NULL THEN
        IF NEW."previousEncryptedDek" IS NOT NULL THEN
            NEW."dekRotatedAt" := now_utc;
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."previousEncryptedDek" IS NULL
       AND (OLD."dekRotatedAt" IS NULL OR OLD."dekRotatedAt" + tenant_previous_key_hold() > now_utc) THEN
        RAISE EXCEPTION 'TENANT_PREVIOUS_KEY_HELD: the previous data key of a workspace is kept until its hold is over';
    END IF;
    IF NEW."encryptedDek" IS DISTINCT FROM OLD."encryptedDek"
       AND (NEW."previousEncryptedDek" IS NULL OR NEW."previousEncryptedDek" = OLD."previousEncryptedDek") THEN
        RAISE EXCEPTION 'TENANT_KEY_ROTATION_OPEN: while a rotation is open both data keys of a workspace change together';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_data_key_guard
    BEFORE INSERT OR UPDATE OF "encryptedDek", "previousEncryptedDek" ON "Tenant"
    FOR EACH ROW EXECUTE FUNCTION tenant_data_key_guard();
