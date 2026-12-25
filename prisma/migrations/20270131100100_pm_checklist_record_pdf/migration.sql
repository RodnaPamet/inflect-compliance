-- Islestone module A32f: a completed checklist record's PDF, filed as an
-- attachment of the record (Islestone's migration 20270116120400_checklist_record_pdf,
-- its sub-phase 4.5c, same licensor; its ADRs 0017 and 0018 and owner decision
-- 474), in the `pm` schema. Its outbox column and its notification type belong to
-- the sending of the PDF, which is not here.
--
-- An attachment and an upload name an item, a page, a check result or a checklist
-- record, one of the four, and say how they stand on it: LISTED, or GENERATED for
-- the PDF the module made. The row-level security policies, the grants and the
-- write-once and removal triggers of `20270115100000_pm_files` hold the new rows
-- as they are.
--
-- Everything here adds or admits: every stored row names no record and is LISTED,
-- which the new CHECKs accept, and the previous release goes on writing such rows.
-- It lists a record's own file nowhere: its reads name the other parents.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."AttachmentPlacement" AS ENUM ('LISTED', 'GENERATED');

-- AlterTable
ALTER TABLE "pm"."Attachment" ADD COLUMN     "checklistRecordId" TEXT,
ADD COLUMN     "placement" "pm"."AttachmentPlacement" NOT NULL DEFAULT 'LISTED';

-- AlterTable
ALTER TABLE "pm"."FileUpload" ADD COLUMN     "checklistRecordId" TEXT,
ADD COLUMN     "placement" "pm"."AttachmentPlacement" NOT NULL DEFAULT 'LISTED';

-- CreateIndex
CREATE INDEX "Attachment_tenantId_checklistRecordId_idx" ON "pm"."Attachment"("tenantId", "checklistRecordId");

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_checklistRecordId_tenantId_fkey" FOREIGN KEY ("checklistRecordId", "tenantId") REFERENCES "pm"."ChecklistRecord"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- One filed PDF a record: the one drawn again after a check that could not
-- finish is written once the first is removed, in the same transaction.
CREATE UNIQUE INDEX "Attachment_one_live_generated_per_record" ON "pm"."Attachment"("tenantId", "checklistRecordId")
    WHERE "placement" = 'GENERATED' AND "deletedAt" IS NULL;

-- The sweep's PDFs whose check could not finish: a workspace's live ones, by
-- when they were filed. Its records without a PDF are on
-- `ChecklistRecord_tenantId_status_completedAt_idx`.
CREATE INDEX "Attachment_generated_pdfs" ON "pm"."Attachment"("tenantId", "createdAt")
    WHERE "placement" = 'GENERATED' AND "deletedAt" IS NULL;

ALTER TABLE "pm"."Attachment" DROP CONSTRAINT "Attachment_parent_columns";
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'COMMENT' AND "commentId" IS NOT NULL AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL) AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'CHECK_RESULT' AND "checkResultId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'CHECKLIST_RECORD' AND "checklistRecordId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
);

-- The same for an upload; a comment's names no comment until it is sent.
ALTER TABLE "pm"."FileUpload" DROP CONSTRAINT "FileUpload_parent_columns";
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'COMMENT' AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL) AND "checkResultId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'CHECK_RESULT' AND "checkResultId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checklistRecordId" IS NULL)
    OR ("parent" = 'CHECKLIST_RECORD' AND "checklistRecordId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
);

-- Only a checklist record's file is GENERATED, and it is always so.
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_placement_parent" CHECK (("placement" = 'GENERATED') = ("parent" = 'CHECKLIST_RECORD'));
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_placement_parent" CHECK (("placement" = 'GENERATED') = ("parent" = 'CHECKLIST_RECORD'));
