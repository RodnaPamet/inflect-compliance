-- Islestone module A30b, a canvas's versions (Islestone's sub-phase 4.2d, same
-- licensor; its owner decision 395).
--
-- 1) `PageVersion.yjsState`: the canvas's Yjs document at that moment, base64,
--    ENCRYPTED (the encrypted-fields manifest), beside `contentJson`, which
--    holds its validated records. NULL on a text page's versions, which keep
--    their projection alone.
-- 2) Write-once (`page_version_write_once`, replaced): the key rotations re-wrap
--    one encrypted column at a time, so an UPDATE passes when it replaces one
--    ciphertext of `contentJson` or of `yjsState` for another and every other
--    column, the other encrypted one included, is unchanged. The DELETE rule
--    is A27a's.
-- Each construct has a catalogue or behaviour test
-- (tests/integration/pm-canvas-versions.test.ts).
--
-- The previous image keeps working: it never reads the new column, and it writes
-- no canvas version.

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."PageVersion" ADD COLUMN     "yjsState" TEXT;

-- ─── 2) Write-once ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "pm"."page_version_write_once"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR OLD."origin" = 'AUTOMATIC' OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'PAGE_VERSION_KEPT: a saved or before-restore page version is kept as long as its page' USING ERRCODE = 'check_violation';
    END IF;
    -- The key rotations' re-wrap: one ciphertext for another, in one column.
    IF (NEW."id", NEW."tenantId", NEW."pageId", NEW."number", NEW."origin", NEW."name", NEW."schemaRevision",
        NEW."createdByUserId", NEW."contributorIds", NEW."createdAt")
       IS NOT DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."pageId", OLD."number", OLD."origin", OLD."name", OLD."schemaRevision",
        OLD."createdByUserId", OLD."contributorIds", OLD."createdAt") THEN
        IF NEW."contentJson" IS DISTINCT FROM OLD."contentJson" AND NEW."yjsState" IS NOT DISTINCT FROM OLD."yjsState"
           AND OLD."contentJson" ~ '^v[0-9]+:' AND NEW."contentJson" ~ '^v[0-9]+:' THEN
            RETURN NEW;
        END IF;
        IF NEW."yjsState" IS DISTINCT FROM OLD."yjsState" AND NEW."contentJson" IS NOT DISTINCT FROM OLD."contentJson"
           AND OLD."yjsState" ~ '^v[0-9]+:' AND NEW."yjsState" ~ '^v[0-9]+:' THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'PAGE_VERSION_FROZEN: a page version is never changed' USING ERRCODE = 'check_violation';
END;
$$;
