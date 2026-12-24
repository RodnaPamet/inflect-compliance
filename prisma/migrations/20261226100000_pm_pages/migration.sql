-- Islestone module A24: the PM module's pages and their tree (module map;
-- Islestone's sub-phase 4.1a, migration `20261230120000_pages`, same licensor;
-- its owner decisions 341 to 346 and ADR 0015), in the `pm` schema.
--
-- 1) Prisma's DDL for Page and PageContent, with two hand edits Prisma cannot
--    express: `sortKey` is COLLATE "C", and the parent key is NO ACTION
--    DEFERRABLE INITIALLY DEFERRED, so a subtree move or a purge is one
--    transaction.
-- 2) A page's parent is in its own tree: the deferred constraint trigger
--    `page_same_scope`, checked at commit (a composite key cannot carry a
--    nullable tree column).
-- 3) The CHECKs: the title's length, `deletedAt` and `deletionId` together,
--    never its own parent, the content's counters.
-- 4) The live tree reads: two partial indexes, one per kind of tree, each
--    leading with `tenantId`.
-- 5) The grants: DELETE on a page for the purge alone; a content row goes with
--    its page's cascade, so `app_user` holds no DELETE on it.
-- 6) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-pages.test.ts).
--
-- PageContent.yjsState, .contentJson and .plainText are encrypted under the
-- workspace key by the application (src/lib/security/encrypted-fields.ts); the
-- database sees ciphertext. Islestone's title-search indexes and its
-- `search_page_titles` need the module's search configuration (A11) and join
-- with page search (A27).
--
-- Additive: the previous image reads none of it.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."Page" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "parentId" TEXT,
    "sortKey" TEXT COLLATE "C" NOT NULL,
    "title" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "contentUpdatedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "deletionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Page_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."PageContent" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "yjsState" TEXT,
    "contentJson" TEXT,
    "plainText" TEXT,
    "schemaRevision" INTEGER NOT NULL DEFAULT 0,
    "stateBytes" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PageContent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Page_tenantId_projectId_parentId_sortKey_idx" ON "pm"."Page"("tenantId", "projectId", "parentId", "sortKey");

-- CreateIndex
CREATE INDEX "Page_tenantId_parentId_idx" ON "pm"."Page"("tenantId", "parentId");

-- CreateIndex
CREATE INDEX "Page_tenantId_deletionId_idx" ON "pm"."Page"("tenantId", "deletionId");

-- CreateIndex
CREATE INDEX "Page_deletedAt_idx" ON "pm"."Page"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Page_id_tenantId_key" ON "pm"."Page"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Page_id_projectId_tenantId_key" ON "pm"."Page"("id", "projectId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PageContent_pageId_key" ON "pm"."PageContent"("pageId");

-- CreateIndex
CREATE INDEX "PageContent_tenantId_idx" ON "pm"."PageContent"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PageContent_pageId_tenantId_key" ON "pm"."PageContent"("pageId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey (hand edit: deferred to commit; Postgres defers only NO ACTION checks)
ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_parentId_tenantId_fkey" FOREIGN KEY ("parentId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "pm"."PageContent" ADD CONSTRAINT "PageContent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageContent" ADD CONSTRAINT "PageContent_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) A page's parent is in its own tree ────────────────────────
--
-- Checked at commit, so a move that rewrites a subtree's `projectId` row by
-- row is judged on its result. The usecases check the same under the page-tree
-- lock first; this is the backstop for any other writer. The rows it reads are
-- the writer's own workspace's, so it runs as the caller, under row-level
-- security.
CREATE OR REPLACE FUNCTION "pm"."page_same_scope"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_row "pm"."Page"%ROWTYPE;
    v_parent_project text;
BEGIN
    -- The row as it stands at commit; it may be gone (purged in the same transaction).
    SELECT * INTO v_row FROM "pm"."Page" WHERE "id" = NEW."id";
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF v_row."parentId" IS NOT NULL THEN
        SELECT "projectId" INTO v_parent_project FROM "pm"."Page"
         WHERE "id" = v_row."parentId" AND "tenantId" = v_row."tenantId";
        IF FOUND AND v_parent_project IS DISTINCT FROM v_row."projectId" THEN
            RAISE EXCEPTION 'PAGE_SCOPE: page % is not in its parent''s tree', v_row."id";
        END IF;
    END IF;
    IF EXISTS (
        SELECT 1 FROM "pm"."Page" c
         WHERE c."parentId" = v_row."id" AND c."tenantId" = v_row."tenantId"
           AND c."projectId" IS DISTINCT FROM v_row."projectId"
    ) THEN
        RAISE EXCEPTION 'PAGE_SCOPE: a page below % is not in its tree', v_row."id";
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER page_same_scope
    AFTER INSERT OR UPDATE OF "parentId", "projectId" ON "pm"."Page"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "pm"."page_same_scope"();

-- ─── 3) CHECKs ────────────────────────────────────────────────────

ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_title_length"
    CHECK (char_length("title") BETWEEN 1 AND 200);
-- One group per delete: both or neither.
ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_deletion_group"
    CHECK (("deletedAt" IS NULL) = ("deletionId" IS NULL));
ALTER TABLE "pm"."Page" ADD CONSTRAINT "Page_not_own_parent"
    CHECK ("parentId" IS NULL OR "parentId" <> "id");
ALTER TABLE "pm"."PageContent" ADD CONSTRAINT "PageContent_sizes"
    CHECK ("schemaRevision" >= 0 AND "stateBytes" >= 0);

-- ─── 4) The live tree reads ───────────────────────────────────────
--
-- Children of one parent in one tree, in order. Prisma cannot declare a
-- partial index; a read spells the predicate exactly.
CREATE INDEX "Page_live_project_tree" ON "pm"."Page" ("tenantId", "projectId", "parentId", "sortKey")
    WHERE "deletedAt" IS NULL AND "projectId" IS NOT NULL;
CREATE INDEX "Page_live_workspace_tree" ON "pm"."Page" ("tenantId", "parentId", "sortKey")
    WHERE "deletedAt" IS NULL AND "projectId" IS NULL;

-- ─── 5) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Page" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."PageContent" TO app_user;
    END IF;
END
$$;

-- ─── 6) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Page', 'PageContent']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
