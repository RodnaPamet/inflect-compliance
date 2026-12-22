-- Islestone module A26b: comments on the PM module's pages (module map;
-- Islestone's sub-phase 4.1d, migration `20270105120100_page_comments`, same
-- licensor; its owner decisions 355, 356 and 364, ADR 0015 §7), in the `pm`
-- schema.
--
-- 1) `PmComment` takes a second parent: `workItemId` nullable, `pageId` added,
--    cascading; exactly one parent by CHECK. The answer key and the item
--    mention key still name an item's comment, so a page's can never be an
--    item's answer. Its document is required already (`bodyJson` NOT NULL).
-- 2) An anchor (decision 355): two Yjs relative positions in base64, both or
--    neither, on a root page comment only: ids and clocks, never text.
-- 3) Replies one level deep: a reply is on its root's page (the key), a page's
--    comment only, never itself; the trigger `comment_reply_one_level`
--    refuses a reply to a reply and a comment moved between conversations.
-- 4) Resolved: when and by whom, both or neither, on a root page comment only.
-- 5) `Mention`'s twin comment key, so a page comment's mention names a comment
--    of its own page. Each key is enforced only when all its columns are set
--    (MATCH SIMPLE), which `Mention_one_parent` makes exact.
-- Each construct has a catalogue test (tests/integration/pm-page-comments.test.ts).
--
-- `PmComment` keeps its grants, policies and row-level security. The previous
-- image keeps working: every read of `PmComment` it makes names a work item,
-- so a page's comment never meets its code, and what it writes is unchanged.

-- ─── 1) PmComment: a work item or a page ──────────────────────────
-- AlterTable
ALTER TABLE "pm"."PmComment" ADD COLUMN     "anchorFrom" TEXT,
ADD COLUMN     "anchorTo" TEXT,
ADD COLUMN     "pageId" TEXT,
ADD COLUMN     "parentCommentId" TEXT,
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "resolvedByUserId" TEXT,
ALTER COLUMN "workItemId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "PmComment_tenantId_pageId_createdAt_idx" ON "pm"."PmComment"("tenantId", "pageId", "createdAt");

-- CreateIndex
CREATE INDEX "PmComment_tenantId_parentCommentId_idx" ON "pm"."PmComment"("tenantId", "parentCommentId");

-- CreateIndex
CREATE UNIQUE INDEX "PmComment_id_pageId_tenantId_key" ON "pm"."PmComment"("id", "pageId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_parentCommentId_pageId_tenantId_fkey" FOREIGN KEY ("parentCommentId", "pageId", "tenantId") REFERENCES "pm"."PmComment"("id", "pageId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_one_parent"
    CHECK (("workItemId" IS NULL) <> ("pageId" IS NULL));

-- ─── 2) The anchor: two positions, on a root page comment ─────────
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_anchor_pair"
    CHECK (("anchorFrom" IS NULL) = ("anchorTo" IS NULL));
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_anchor_page_root"
    CHECK ("anchorFrom" IS NULL OR ("pageId" IS NOT NULL AND "parentCommentId" IS NULL));
-- Positions only: base64, bounded, so no text can be stored in them. Postgres
-- caps a regular expression's repetition count, so the length is its own term.
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_anchor_shape"
    CHECK (
        ("anchorFrom" IS NULL OR ("anchorFrom" ~ '^[A-Za-z0-9+/]+={0,2}$' AND char_length("anchorFrom") <= 512))
        AND ("anchorTo" IS NULL OR ("anchorTo" ~ '^[A-Za-z0-9+/]+={0,2}$' AND char_length("anchorTo") <= 512))
    );

-- ─── 3) Replies: a page's comments only, one level deep ───────────
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_reply_page_only"
    CHECK ("parentCommentId" IS NULL OR ("pageId" IS NOT NULL AND "parentCommentId" <> "id"));

CREATE OR REPLACE FUNCTION "pm"."comment_reply_one_level"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NEW."parentCommentId" IS NOT NULL AND EXISTS (
        SELECT 1 FROM "pm"."PmComment" p
         WHERE p."tenantId" = NEW."tenantId"
           AND p."id" = NEW."parentCommentId"
           AND p."parentCommentId" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'COMMENT_REPLY_TO_REPLY: a reply answers a root comment, never another reply'
            USING ERRCODE = 'check_violation';
    END IF;
    -- A comment's place never changes: a root with replies never becomes a
    -- reply, and a reply stays its root's.
    IF TG_OP = 'UPDATE' AND NEW."parentCommentId" IS DISTINCT FROM OLD."parentCommentId" THEN
        RAISE EXCEPTION 'COMMENT_REPLY_TO_REPLY: a comment never moves between conversations'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER comment_reply_one_level
    BEFORE INSERT OR UPDATE OF "parentCommentId" ON "pm"."PmComment"
    FOR EACH ROW EXECUTE FUNCTION "pm"."comment_reply_one_level"();

-- ─── 4) Resolved: a root page comment ─────────────────────────────
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_resolved_pair"
    CHECK (("resolvedAt" IS NULL) = ("resolvedByUserId" IS NULL));
ALTER TABLE "pm"."PmComment" ADD CONSTRAINT "PmComment_resolved_page_root"
    CHECK ("resolvedAt" IS NULL OR ("pageId" IS NOT NULL AND "parentCommentId" IS NULL));

-- ─── 5) Mention: a page comment's key ─────────────────────────────
-- AddForeignKey
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_commentId_pageId_tenantId_fkey" FOREIGN KEY ("commentId", "pageId", "tenantId") REFERENCES "pm"."PmComment"("id", "pageId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
