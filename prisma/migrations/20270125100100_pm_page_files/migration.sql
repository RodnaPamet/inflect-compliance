-- Islestone module A32a: files on pages, canvases and their comments
-- (Islestone's migration 20270113120000_page_attachments, its sub-phase 4.4c,
-- same licensor; its ADR 0017), in the `pm` schema.
--
-- An attachment and an upload name an item or a page, one of the two; a comment's
-- file names its comment's own. The row-level security policies, the grants and
-- the write-once and removal triggers of `20270115100000_pm_files` hold the new
-- rows as they are.
--
-- Everything here adds or admits: every stored row has an item and no page, which
-- the new CHECKs accept, and the previous release goes on writing such rows. It
-- reads a page's file nowhere: its reads name an item.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."Attachment" ADD COLUMN     "pageId" TEXT,
ALTER COLUMN "workItemId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "pm"."FileUpload" ADD COLUMN     "pageId" TEXT,
ALTER COLUMN "workItemId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Attachment_tenantId_pageId_createdAt_idx" ON "pm"."Attachment"("tenantId", "pageId", "createdAt");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_pageId_idx" ON "pm"."FileUpload"("tenantId", "pageId");

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_commentId_pageId_tenantId_fkey" FOREIGN KEY ("commentId", "pageId", "tenantId") REFERENCES "pm"."PmComment"("id", "pageId", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- An attachment's parent: its own column, and for a comment's file the column of
-- the place the comment is on, so one of the two composite keys holds it there.
ALTER TABLE "pm"."Attachment" DROP CONSTRAINT "Attachment_parent_columns";
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL)
    OR ("parent" = 'COMMENT' AND "commentId" IS NOT NULL AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL))
);

-- The same for an upload; a comment's names no comment until it is sent.
ALTER TABLE "pm"."FileUpload" DROP CONSTRAINT "FileUpload_parent_columns";
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL)
    OR ("parent" = 'COMMENT' AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL))
);
