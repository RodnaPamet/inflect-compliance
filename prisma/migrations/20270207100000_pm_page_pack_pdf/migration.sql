-- Islestone module A34j: an electrical design's documentation pack PDF, filed as a
-- GENERATED attachment of its canvas (Islestone's migration
-- 20270119120000_page_generated_pdf, its sub-phase 4.6g, same licensor; its owner
-- decisions 408, 417 and 593), in the `pm` schema.
--
--   1. The two placement CHECKs of `20270131120100_pm_embedded_images`, replaced:
--      GENERATED is allowed on a page too. Every other rule is as it was: a
--      checklist record's file is always GENERATED, and only a page's is EMBEDDED.
--   2. At most one live GENERATED attachment a page: making the PDF again removes
--      the previous one before it attaches the new one, in the same transaction.
--   3. What a page's PDF was made from, which its "stale" note is read from: when the
--      drawing it shows was stored, and the attachment ids of the underlays it drew
--      and of those it could not draw yet. A JSON object, on that PDF's row alone.
--
-- Everything here adds or admits: every stored row holds the new CHECKs as it
-- stands, and the previous release goes on writing such rows.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."Attachment" ADD COLUMN     "packSourceJson" JSONB;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

ALTER TABLE "pm"."Attachment" DROP CONSTRAINT "Attachment_placement_parent";
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_placement_parent" CHECK (
    ("placement" = 'LISTED' AND "parent" <> 'CHECKLIST_RECORD')
    OR ("placement" = 'EMBEDDED' AND "parent" = 'PAGE')
    OR ("placement" = 'GENERATED' AND "parent" IN ('CHECKLIST_RECORD', 'PAGE'))
);
ALTER TABLE "pm"."FileUpload" DROP CONSTRAINT "FileUpload_placement_parent";
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_placement_parent" CHECK (
    ("placement" = 'LISTED' AND "parent" <> 'CHECKLIST_RECORD')
    OR ("placement" = 'EMBEDDED' AND "parent" = 'PAGE')
    OR ("placement" = 'GENERATED' AND "parent" IN ('CHECKLIST_RECORD', 'PAGE'))
);

CREATE UNIQUE INDEX "Attachment_one_live_generated_per_page" ON "pm"."Attachment"("tenantId", "pageId")
    WHERE "placement" = 'GENERATED' AND "parent" = 'PAGE' AND "deletedAt" IS NULL;

ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_pack_source_page_pdf" CHECK (
    "packSourceJson" IS NULL
    OR ("placement" = 'GENERATED' AND "parent" = 'PAGE' AND jsonb_typeof("packSourceJson") = 'object')
);
