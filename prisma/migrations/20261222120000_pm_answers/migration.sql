-- Islestone module A10c: questions and the marked answer (Islestone's
-- sub-phase 2.4b, its ADR 0002 §15 and owner decisions 113 to 118, same
-- licensor), in the `pm` schema.
--
-- 1) Prisma's DDL: WorkItem.answerCommentId, its index and the composite FK
--    to PmComment(id, workItemId, tenantId), which makes another item's
--    comment unstorable. NO ACTION, so the purge's cascade from an item to its
--    comments (one statement) passes.
-- 2) The backstop Prisma cannot declare: comments are soft-deleted, so the FK
--    cannot see a delete of the marked comment. The usecase refuses it (clear
--    the answer first); this trigger refuses setting "deletedAt" on a comment
--    an item marks, for any writer. It watches "deletedAt" only: the
--    key-rotation sweeps re-wrap the encrypted text with an UPDATE that must
--    pass.
-- Each has a catalogue test (tests/integration/pm-questions.test.ts). No new
-- table and no row-level security change.

-- ─── 1) Column, index and FK ──────────────────────────────────────

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "answerCommentId" TEXT;

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_answerCommentId_idx" ON "pm"."WorkItem"("tenantId", "answerCommentId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_answerCommentId_id_tenantId_fkey" FOREIGN KEY ("answerCommentId", "id", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) The marked answer is never soft-deleted ───────────────────
CREATE OR REPLACE FUNCTION "pm"."comment_answer_not_deleted"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "pm"."WorkItem"
         WHERE "tenantId" = OLD."tenantId" AND "answerCommentId" = OLD."id"
    ) THEN
        RAISE EXCEPTION 'ANSWER_COMMENT_LOCKED: comment % is a work item''s marked answer; clear the answer first', OLD."id"
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER comment_answer_not_deleted
    BEFORE UPDATE OF "deletedAt" ON "pm"."PmComment"
    FOR EACH ROW
    WHEN (OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL)
    EXECUTE FUNCTION "pm"."comment_answer_not_deleted"();
