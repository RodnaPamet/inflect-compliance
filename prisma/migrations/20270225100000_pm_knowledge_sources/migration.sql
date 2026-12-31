-- Islestone module 6.5b1: what the PM module keeps of its texts in the
-- Platform's knowledge store, in the `pm` schema. One new table and nothing
-- else: no existing row or index changes, and no container reads it yet.
--
-- One row per source: a work item (its title and description), a page (its
-- title and body), or one comment on either. A row says that the index has the
-- text as it is now, or since when it is due. It holds no text and no vector;
-- those stand in "KnowledgeChunk" and its embeddings, which name their source by
-- a text and an id and have no key to it. This table has real keys: it goes
-- with the item, the page, the comment and the workspace.

-- ─── 1) Table ─────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."KnowledgeSource" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT,
    "pageId" TEXT,
    "commentId" TEXT,
    "dueAt" TIMESTAMP(3),
    "changes" INTEGER NOT NULL DEFAULT 1,
    "indexedAt" TIMESTAMP(3),
    "revision" TEXT,

    CONSTRAINT "KnowledgeSource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "KnowledgeSource_tenantId_pageId_idx" ON "pm"."KnowledgeSource"("tenantId", "pageId");

-- CreateIndex
CREATE INDEX "KnowledgeSource_tenantId_commentId_idx" ON "pm"."KnowledgeSource"("tenantId", "commentId");

-- CreateIndex
CREATE INDEX "KnowledgeSource_tenantId_dueAt_idx" ON "pm"."KnowledgeSource"("tenantId", "dueAt");

-- AddForeignKey
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a comment's row is of a comment on the same item, or on the
-- same page. The one whose key is NULL is not checked (MATCH SIMPLE).
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_commentId_workItemId_tenantId_fkey" FOREIGN KEY ("commentId", "workItemId", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_commentId_pageId_tenantId_fkey" FOREIGN KEY ("commentId", "pageId", "tenantId") REFERENCES "pm"."PmComment"("id", "pageId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- One row per source. An item's own row names no page and no comment, so NULLs
-- must collide (Prisma declares the index; it cannot say NULLS NOT DISTINCT).
CREATE UNIQUE INDEX "KnowledgeSource_tenantId_workItemId_pageId_commentId_key" ON "pm"."KnowledgeSource"("tenantId", "workItemId", "pageId", "commentId") NULLS NOT DISTINCT;

ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_item_or_page"
    CHECK (num_nonnulls("workItemId", "pageId") = 1);
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_changes_positive"
    CHECK ("changes" >= 1);
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_indexed_with_revision"
    CHECK (("indexedAt" IS NULL) = ("revision" IS NULL));
-- A row the index has never had is due: nothing else would ever take it.
ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_due_until_indexed"
    CHECK ("dueAt" IS NOT NULL OR "indexedAt" IS NOT NULL);

-- ─── 3) Grants and row-level security ─────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."KnowledgeSource" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."KnowledgeSource" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."KnowledgeSource" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."KnowledgeSource" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."KnowledgeSource" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."KnowledgeSource" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."KnowledgeSource" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
