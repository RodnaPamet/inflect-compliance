-- Islestone module A27a: the versions of a PM page (module map; Islestone's
-- sub-phase 4.1e, migrations `20270106120000_page_version_origin_enum` and
-- `20270106120100_page_versions`, same licensor; its owner decisions 348 and
-- 349, ADR 0015 §4), in the `pm` schema.
--
-- 1) `PageVersion`: a page's validated content at one moment, encrypted
--    through the manifest, numbered from 1 per page, inserted by the
--    collaboration server's store path alone. `PageContent.editingSince` and
--    `contributorIds`: that path's notes for the next version.
-- 2) The CHECKs: a positive number and revision; a name on a saved version
--    only, 1 to 120 characters; a person on every version but an automatic one.
-- 3) Write-once (`page_version_write_once`): an UPDATE is refused unless it is
--    the key rotations' re-wrap of `contentJson` (one ciphertext for another,
--    every other column unchanged); a DELETE is refused unless the version is
--    AUTOMATIC (the compaction thins those), the delete is a cascade (the
--    page's purge) or the workspace itself is being purged.
-- 4) The grants, and row-level security with the module-visibility policy.
--    `app_user` holds no UPDATE: the rotations run as the table's owner.
-- Each construct has a catalogue test (tests/integration/pm-page-versions-collab.test.ts).
--
-- The previous image keeps working: it never reads the new table or columns,
-- and its store path writes `PageContent` without them (their defaults hold).

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."PageVersionOrigin" AS ENUM ('AUTOMATIC', 'SAVED', 'BEFORE_RESTORE');

-- AlterTable
ALTER TABLE "pm"."PageContent" ADD COLUMN     "contributorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "editingSince" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "pm"."PageVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "origin" "pm"."PageVersionOrigin" NOT NULL,
    "name" TEXT,
    "contentJson" TEXT NOT NULL,
    "schemaRevision" INTEGER NOT NULL,
    "createdByUserId" TEXT,
    "contributorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PageVersion_tenantId_origin_createdAt_idx" ON "pm"."PageVersion"("tenantId", "origin", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PageVersion_tenantId_pageId_number_key" ON "pm"."PageVersion"("tenantId", "pageId", "number");

-- AddForeignKey
ALTER TABLE "pm"."PageVersion" ADD CONSTRAINT "PageVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageVersion" ADD CONSTRAINT "PageVersion_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
ALTER TABLE "pm"."PageVersion" ADD CONSTRAINT "PageVersion_number_positive"
    CHECK ("number" >= 1 AND "schemaRevision" >= 1);
ALTER TABLE "pm"."PageVersion" ADD CONSTRAINT "PageVersion_name"
    CHECK ("name" IS NULL OR ("origin" = 'SAVED' AND char_length("name") BETWEEN 1 AND 120));
ALTER TABLE "pm"."PageVersion" ADD CONSTRAINT "PageVersion_creator"
    CHECK (("origin" = 'AUTOMATIC') = ("createdByUserId" IS NULL));

-- ─── 3) Write-once ────────────────────────────────────────────────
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
    IF NEW."contentJson" IS DISTINCT FROM OLD."contentJson"
       AND OLD."contentJson" ~ '^v[0-9]+:' AND NEW."contentJson" ~ '^v[0-9]+:'
       AND (NEW."id", NEW."tenantId", NEW."pageId", NEW."number", NEW."origin", NEW."name", NEW."schemaRevision",
            NEW."createdByUserId", NEW."contributorIds", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."pageId", OLD."number", OLD."origin", OLD."name", OLD."schemaRevision",
            OLD."createdByUserId", OLD."contributorIds", OLD."createdAt") THEN
        -- The key rotations' re-wrap: one ciphertext for another.
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'PAGE_VERSION_FROZEN: a page version is never changed' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER page_version_write_once
    BEFORE UPDATE OR DELETE ON "pm"."PageVersion"
    FOR EACH ROW EXECUTE FUNCTION "pm"."page_version_write_once"();

-- ─── 4) Grants and row-level security ─────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, DELETE ON "pm"."PageVersion" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."PageVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PageVersion" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."PageVersion";
CREATE POLICY tenant_isolation ON "pm"."PageVersion"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."PageVersion";
CREATE POLICY tenant_isolation_insert ON "pm"."PageVersion"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."PageVersion";
CREATE POLICY superuser_bypass ON "pm"."PageVersion"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."PageVersion";
CREATE POLICY module_visibility ON "pm"."PageVersion" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
