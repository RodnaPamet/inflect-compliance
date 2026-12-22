-- Islestone module A32d: evidence of a check result (Islestone's migration
-- 20270114120400_check_result_attachments, its sub-phase 4.5b, same licensor; its
-- ADRs 0017 and 0018), in the `pm` schema.
--
-- An attachment and an upload name an item, a page or a check result, one of the
-- three. The row-level security policies, the grants and the write-once and
-- removal triggers of `20270115100000_pm_files` hold the new rows as they are.
--
-- Everything here adds or admits: every stored row names no result, which the new
-- CHECKs accept, and the previous release goes on writing such rows. It reads a
-- result's file nowhere: its reads name an item or a page.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."Attachment" ADD COLUMN     "checkResultId" TEXT;

-- AlterTable
ALTER TABLE "pm"."FileUpload" ADD COLUMN     "checkResultId" TEXT;

-- CreateIndex
CREATE INDEX "Attachment_tenantId_checkResultId_idx" ON "pm"."Attachment"("tenantId", "checkResultId");

-- CreateIndex
CREATE INDEX "FileUpload_tenantId_checkResultId_idx" ON "pm"."FileUpload"("tenantId", "checkResultId");

-- AddForeignKey
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_checkResultId_tenantId_fkey" FOREIGN KEY ("checkResultId", "tenantId") REFERENCES "pm"."CheckResult"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

ALTER TABLE "pm"."Attachment" DROP CONSTRAINT "Attachment_parent_columns";
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
    OR ("parent" = 'COMMENT' AND "commentId" IS NOT NULL AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL) AND "checkResultId" IS NULL)
    OR ("parent" = 'CHECK_RESULT' AND "checkResultId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL)
);

-- The same for an upload; a comment's names no comment until it is sent.
ALTER TABLE "pm"."FileUpload" DROP CONSTRAINT "FileUpload_parent_columns";
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_parent_columns" CHECK (
    ("parent" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "pageId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
    OR ("parent" = 'PAGE' AND "pageId" IS NOT NULL AND "workItemId" IS NULL AND "commentId" IS NULL AND "checkResultId" IS NULL)
    OR ("parent" = 'COMMENT' AND ("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL) AND "checkResultId" IS NULL)
    OR ("parent" = 'CHECK_RESULT' AND "checkResultId" IS NOT NULL AND "workItemId" IS NULL AND "pageId" IS NULL AND "commentId" IS NULL)
);

-- Evidence is frozen with its result, for every writer: a file is added to a
-- result, or taken from it by a person, only while the record is Started, the
-- result is live and its section is not signed. A hard delete is not a person's:
-- it follows a purged record or workspace, a removed file past its days, or a
-- held file, which no signed section and no completed record has.
CREATE OR REPLACE FUNCTION "pm"."check_result_attachment_frozen"() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    r_record_id text;
    r_status "pm"."ChecklistRecordStatus";
    r_removed_in integer;
    r_section_id text;
BEGIN
    IF NEW."parent" <> 'CHECK_RESULT' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW."deletedAt" IS NOT DISTINCT FROM OLD."deletedAt" THEN
        RETURN NEW;
    END IF;

    SELECT w."id", w."status", r."removedInVersionNumber", c."sectionId"
      INTO r_record_id, r_status, r_removed_in, r_section_id
      FROM "pm"."CheckResult" r
      JOIN "pm"."ChecklistRecord" w ON w."id" = r."recordId" AND w."tenantId" = r."tenantId"
      JOIN "pm"."ChecklistCheck" c ON c."id" = r."checkId" AND c."versionId" = r."versionId" AND c."tenantId" = r."tenantId"
     WHERE r."id" = NEW."checkResultId" AND r."tenantId" = NEW."tenantId";

    IF r_status IS DISTINCT FROM 'STARTED' THEN
        RAISE EXCEPTION 'RECORD_FROZEN: evidence changes only on a started record'
            USING ERRCODE = 'check_violation';
    END IF;
    IF r_removed_in IS NOT NULL THEN
        RAISE EXCEPTION 'RESULT_REMOVED: the evidence of a result a move removed is never changed'
            USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "pm"."ChecklistSignOff" o
         WHERE o."tenantId" = NEW."tenantId" AND o."recordId" = r_record_id AND o."sectionId" = r_section_id
           AND o."supersededAt" IS NULL AND o."signedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'SECTION_SIGNED: a signed section''s evidence is never changed'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER check_result_attachment_frozen
    BEFORE INSERT OR UPDATE OF "deletedAt" ON "pm"."Attachment"
    FOR EACH ROW EXECUTE FUNCTION "pm"."check_result_attachment_frozen"();
