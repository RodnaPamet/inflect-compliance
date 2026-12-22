-- Islestone module A29a: a PM page's kind (module map; Islestone's sub-phase
-- 4.2a, migration `20270103120100_page_kind`, same licensor; its owner
-- decision 376, ADR 0016 §1), in the `pm` schema.
--
-- 1) `PageKind` and `Page.kind`: a text page, or a canvas. Every page that
--    exists is a text page (the default), written by a catalogue change, not a
--    rewrite of the table.
-- 2) `page_kind_immutable`: a page's kind is chosen when it is made. Its stored
--    document is read through that kind's schema, so a changed kind would
--    refuse everything the page holds. Every role is held to it.
-- No new table, so no grant and no policy: `Page`'s own cover the column.
-- Catalogue test: tests/integration/pm-canvas-kind.test.ts.
--
-- The previous image keeps working: it never reads the column, and its creates
-- take the default.

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."PageKind" AS ENUM ('TEXT', 'CANVAS');

-- AlterTable
ALTER TABLE "pm"."Page" ADD COLUMN     "kind" "pm"."PageKind" NOT NULL DEFAULT 'TEXT';

-- ─── 2) The kind never changes ────────────────────────────────────
CREATE OR REPLACE FUNCTION "pm"."page_kind_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NEW."kind" IS DISTINCT FROM OLD."kind" THEN
        RAISE EXCEPTION 'PAGE_KIND_IMMUTABLE: a page is a text page or a canvas from the day it is made' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "page_kind_immutable"
    BEFORE UPDATE OF "kind" ON "pm"."Page"
    FOR EACH ROW EXECUTE FUNCTION "pm"."page_kind_immutable"();
