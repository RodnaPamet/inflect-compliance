-- Islestone module A34d: a canvas's own kind (module map; Islestone's sub-phase
-- 4.6a, migrations `20270117120000_canvas_kind_enum` and
-- `20270117120100_canvas_kind`, same licensor; its owner decision 401, ADR 0016
-- §10), in the `pm` schema.
--
-- 1) `CanvasKind` and `Page.canvasKind`: a whiteboard, or an electrical design.
--    NULL exactly on a text page (CHECK). Every canvas that exists is a
--    whiteboard.
-- 2) `page_canvas_kind_default`: a canvas made without a kind is a whiteboard.
--    The previous image creates canvases without naming one, so its creates
--    pass during a roll.
-- 3) `page_canvas_kind_immutable`: the kind is chosen when the canvas is made.
--    What a canvas may hold is read by it, so a changed kind would drop a
--    whiteboard's stickies, or a drawing's symbols, at the next store. Every
--    role is held to it.
-- No new table, so no grant and no policy: `Page`'s own cover the column.
-- Test: tests/integration/pm-canvas-kind.test.ts.

-- ─── 1) Prisma's DDL, the stored canvases and the CHECK ───────────
-- CreateEnum
CREATE TYPE "pm"."CanvasKind" AS ENUM ('WHITEBOARD', 'ELECTRICAL_DESIGN');

-- AlterTable
ALTER TABLE "pm"."Page" ADD COLUMN     "canvasKind" "pm"."CanvasKind";

UPDATE "pm"."Page" SET "canvasKind" = 'WHITEBOARD' WHERE "kind" = 'CANVAS' AND "canvasKind" IS NULL;

-- ─── 2) A canvas without a kind is a whiteboard ───────────────────
CREATE OR REPLACE FUNCTION "pm"."page_canvas_kind_default"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NEW."kind" = 'CANVAS' AND NEW."canvasKind" IS NULL THEN
        NEW."canvasKind" := 'WHITEBOARD';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "page_canvas_kind_default"
    BEFORE INSERT ON "pm"."Page"
    FOR EACH ROW EXECUTE FUNCTION "pm"."page_canvas_kind_default"();

ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_canvas_kind_on_canvas"
    CHECK (("kind" = 'CANVAS') = ("canvasKind" IS NOT NULL));

-- ─── 3) The kind never changes ────────────────────────────────────
CREATE OR REPLACE FUNCTION "pm"."page_canvas_kind_immutable"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NEW."canvasKind" IS DISTINCT FROM OLD."canvasKind" THEN
        RAISE EXCEPTION 'PAGE_CANVAS_KIND_IMMUTABLE: a canvas is a whiteboard or an electrical design from the day it is made' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "page_canvas_kind_immutable"
    BEFORE UPDATE OF "canvasKind" ON "pm"."Page"
    FOR EACH ROW EXECUTE FUNCTION "pm"."page_canvas_kind_immutable"();
