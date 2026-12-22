-- Islestone module A32g: search over attachments' names (module map;
-- Islestone's sub-phases 4.4b and 4.4c and its owner decision 452; migrations
-- `20270111120200_attachment_search` and `20270113120000_page_attachments`,
-- same licensor), in the `pm` schema.
--
-- 1) `AttachmentSearchVector`: the stemmed words of each LISTED attachment's
--    name, on a work item, a page or a comment of either. The name stays
--    encrypted in `StoredFile`; `lexemes` is a PLAINTEXT derivative of it,
--    which decision 452 accepts as 124 does for descriptions. A sibling of
--    `SearchVector` and `PageSearchVector`, so their pinned functions do not
--    change. A check result's evidence and a checklist record's PDF are never
--    indexed (its decision 477): the row has no column for either.
-- 2) Its grants and row-level security, with the module-visibility policy, and
--    the columns the search functions' owner reads.
-- 3) `search_attachment_names` (items) and `search_page_attachment_names`
--    (pages), on the pattern of `20270116100100_pm_search_vectors`.
--
-- Rows are written only by `AttachmentSearchVectorRepository`: the usecases
-- that attach a file and take one away, in their transaction, and the
-- `pm-search-index-rebuild` job, whose nightly run fills the table for the
-- attachments that are there already. The attachment and the workspace cascade.
--
-- Additive: the previous image reads none of it.

-- ─── 1) The vectors ───────────────────────────────────────────────

-- CreateTable
CREATE TABLE "pm"."AttachmentSearchVector" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "workItemId" TEXT,
    "pageId" TEXT,
    "commentId" TEXT,
    "lexemes" tsvector NOT NULL,
    "configName" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttachmentSearchVector_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AttachmentSearchVector_tenantId_workItemId_idx" ON "pm"."AttachmentSearchVector"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "AttachmentSearchVector_tenantId_pageId_idx" ON "pm"."AttachmentSearchVector"("tenantId", "pageId");

-- CreateIndex
CREATE INDEX "AttachmentSearchVector_tenantId_revision_idx" ON "pm"."AttachmentSearchVector"("tenantId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "AttachmentSearchVector_attachmentId_tenantId_key" ON "pm"."AttachmentSearchVector"("attachmentId", "tenantId");

-- The key the vector points at.
-- CreateIndex
CREATE UNIQUE INDEX "Attachment_id_tenantId_key" ON "pm"."Attachment"("id", "tenantId");

-- The rebuild walks a workspace's attachments in id order.
-- CreateIndex
CREATE INDEX "Attachment_tenantId_id_idx" ON "pm"."Attachment"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "pm"."AttachmentSearchVector" ADD CONSTRAINT "AttachmentSearchVector_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."AttachmentSearchVector" ADD CONSTRAINT "AttachmentSearchVector_attachmentId_tenantId_fkey" FOREIGN KEY ("attachmentId", "tenantId") REFERENCES "pm"."Attachment"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The match and the walk, as `SearchVector`'s.
CREATE INDEX "AttachmentSearchVector_search_lexemes" ON "pm"."AttachmentSearchVector"
    USING gin ("tenantId", "lexemes")
    WHERE "configName" = 'pm.pm_bg_en';
CREATE INDEX "AttachmentSearchVector_search_recent" ON "pm"."AttachmentSearchVector" ("tenantId", "updatedAt", "id")
    WHERE "configName" = 'pm.pm_bg_en';

ALTER TABLE "pm"."AttachmentSearchVector" ADD CONSTRAINT "AttachmentSearchVector_config_name"
    CHECK ("configName" = 'pm.pm_bg_en');
ALTER TABLE "pm"."AttachmentSearchVector" ADD CONSTRAINT "AttachmentSearchVector_revision_positive"
    CHECK ("revision" >= 1);
-- An item's file or an item comment's names its item; a page's or a page comment's its page.
ALTER TABLE "pm"."AttachmentSearchVector" ADD CONSTRAINT "AttachmentSearchVector_one_parent"
    CHECK (("workItemId" IS NOT NULL) <> ("pageId" IS NOT NULL));

-- ─── 2) Grants and row-level security ─────────────────────────────
--
-- UPDATE: a write replaces its row (INSERT … ON CONFLICT DO UPDATE). DELETE: a
-- removed file's vector goes with the removal.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."AttachmentSearchVector" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."AttachmentSearchVector" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."AttachmentSearchVector" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."AttachmentSearchVector";
CREATE POLICY tenant_isolation ON "pm"."AttachmentSearchVector"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."AttachmentSearchVector";
CREATE POLICY tenant_isolation_insert ON "pm"."AttachmentSearchVector"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."AttachmentSearchVector";
CREATE POLICY superuser_bypass ON "pm"."AttachmentSearchVector"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."AttachmentSearchVector";
CREATE POLICY module_visibility ON "pm"."AttachmentSearchVector" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

-- Exactly the columns the two functions read; never a file's name, which is
-- ciphertext in "StoredFile" anyway. The role already reads the items', pages',
-- comments' and projects' columns they need.
GRANT SELECT ("id", "tenantId", "attachmentId", "workItemId", "pageId", "commentId", "lexemes", "configName", "updatedAt") ON "pm"."AttachmentSearchVector" TO app_search_definer;
GRANT SELECT ("id", "tenantId", "placement", "deletedAt") ON "pm"."Attachment" TO app_search_definer;

-- ─── 3) The search functions ──────────────────────────────────────

-- Live, listed attachments of live, visible items and of their live comments,
-- bounded as `search_item_contents` is: every predicate applies before the
-- bound, and the newest 2,000 matches are ranked. Each item once, with its best
-- attachment.
CREATE FUNCTION "pm"."search_attachment_names"(
    p_query text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("attachmentId" text, "workItemId" text, "pageId" text, "commentId" text, "rank" double precision, "bounded" boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $fn$
#variable_conflict use_column
DECLARE
    v_tenant text := NULLIF(current_setting('app.tenant_id', true), '');
    v_held boolean := 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ','));
BEGIN
    IF v_tenant IS NULL OR v_held IS NOT TRUE THEN
        RETURN;
    END IF;
    RETURN QUERY
    WITH sized AS MATERIALIZED (
        -- A large workspace: 100,000 name vectors or more.
        SELECT count(*) >= 100000 AS "large"
          FROM (SELECT s."id" FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 100000) z
    ), dense AS MATERIALIZED (
        -- Do the 2,000 newest vectors hold at least 100 matches?
        SELECT count(*) >= 100 AS "dense"
          FROM (SELECT s."lexemes" FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 2000) z
         WHERE z."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), recent AS MATERIALIZED (
        -- The walk: the matches among the newest 50,000 vectors, newest first, stopping at 2,001.
        SELECT s."id", s."attachmentId", s."workItemId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM (SELECT s."id", s."tenantId", s."attachmentId", s."workItemId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
                  FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 50000) s
          JOIN "pm"."Attachment" a ON a."id" = s."attachmentId" AND a."tenantId" = s."tenantId"
          JOIN "pm"."WorkItem" w ON w."id" = s."workItemId" AND w."tenantId" = s."tenantId"
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE (SELECT z."large" FROM sized z) AND (SELECT z."dense" FROM dense z)
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND a."deletedAt" IS NULL AND a."placement" = 'LISTED'
           AND w."deletedAt" IS NULL
           AND (s."commentId" IS NULL
                OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                            WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
         ORDER BY s."updatedAt" DESC, s."id" DESC
         LIMIT 2001
    ), matched AS MATERIALIZED (
        -- Every match of a live, listed attachment, on the vector index.
        SELECT s."id", s."attachmentId", s."workItemId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM "pm"."AttachmentSearchVector" s
          JOIN "pm"."Attachment" a ON a."id" = s."attachmentId" AND a."tenantId" = s."tenantId"
         WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND a."deletedAt" IS NULL AND a."placement" = 'LISTED'
    ), live AS MATERIALIZED (
        -- The live, visible items, index-only.
        SELECT w."id"
          FROM "pm"."WorkItem" w
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE w."tenantId" = v_tenant
           AND w."deletedAt" IS NULL
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
    ), candidates AS MATERIALIZED (
        SELECT k."id", k."attachmentId", k."workItemId", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM recent k
         WHERE (SELECT count(*) FROM recent) > 2000
        UNION ALL
        SELECT k."id", k."attachmentId", k."workItemId", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM (
            SELECT s."id", s."attachmentId", s."workItemId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
              FROM matched s
              JOIN live l ON l."id" = s."workItemId"
             WHERE (s."commentId" IS NULL
                    OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                                WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
             ORDER BY s."updatedAt" DESC, s."id" DESC
             LIMIT 2001
          ) k
         WHERE (SELECT count(*) FROM recent) <= 2000
    )
    SELECT /* pm:search-definer */ m."attachmentId", m."workItemId", m."pageId", m."commentId", m."rank", m."bounded"
      FROM (
        SELECT DISTINCT ON (r."workItemId") r."attachmentId", r."workItemId", r."pageId", r."commentId",
               ts_rank(r."lexemes", websearch_to_tsquery('pm.pm_bg_en', p_query))::double precision AS "rank",
               r."bounded"
          FROM (
            SELECT k."attachmentId", k."workItemId", k."pageId", k."commentId", k."lexemes",
                   (count(*) OVER ()) > 2000 AS "bounded",
                   row_number() OVER (ORDER BY k."updatedAt" DESC, k."id" DESC) AS "recency"
              FROM candidates k
          ) r
         WHERE r."recency" <= 2000
         ORDER BY r."workItemId", "rank" DESC, (r."commentId" IS NULL) DESC, r."attachmentId" ASC
      ) m
     ORDER BY m."rank" DESC, m."workItemId" ASC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- The page branch, with the page tree's visibility: a workspace page, or one of
-- a live, unarchived, visible project. Each page once, with its best attachment.
CREATE FUNCTION "pm"."search_page_attachment_names"(
    p_query text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("attachmentId" text, "pageId" text, "commentId" text, "rank" double precision, "bounded" boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $fn$
#variable_conflict use_column
DECLARE
    v_tenant text := NULLIF(current_setting('app.tenant_id', true), '');
    v_held boolean := 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ','));
BEGIN
    IF v_tenant IS NULL OR v_held IS NOT TRUE THEN
        RETURN;
    END IF;
    RETURN QUERY
    WITH sized AS MATERIALIZED (
        -- A large workspace: 100,000 name vectors or more.
        SELECT count(*) >= 100000 AS "large"
          FROM (SELECT s."id" FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 100000) z
    ), dense AS MATERIALIZED (
        -- Do the 2,000 newest vectors hold at least 100 matches?
        SELECT count(*) >= 100 AS "dense"
          FROM (SELECT s."lexemes" FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 2000) z
         WHERE z."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), recent AS MATERIALIZED (
        -- The walk: the matches among the newest 50,000 vectors, newest first, stopping at 2,001.
        SELECT s."id", s."attachmentId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM (SELECT s."id", s."tenantId", s."attachmentId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
                  FROM "pm"."AttachmentSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 50000) s
          JOIN "pm"."Attachment" a ON a."id" = s."attachmentId" AND a."tenantId" = s."tenantId"
          JOIN "pm"."Page" g ON g."id" = s."pageId" AND g."tenantId" = s."tenantId"
          LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"
         WHERE (SELECT z."large" FROM sized z) AND (SELECT z."dense" FROM dense z)
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND a."deletedAt" IS NULL AND a."placement" = 'LISTED'
           AND g."deletedAt" IS NULL
           AND (s."commentId" IS NULL
                OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                            WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
           AND (g."projectId" IS NULL OR (p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND (p_all_projects IS TRUE OR g."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))
         ORDER BY s."updatedAt" DESC, s."id" DESC
         LIMIT 2001
    ), matched AS MATERIALIZED (
        -- Every match of a live, listed attachment, on the vector index.
        SELECT s."id", s."attachmentId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM "pm"."AttachmentSearchVector" s
          JOIN "pm"."Attachment" a ON a."id" = s."attachmentId" AND a."tenantId" = s."tenantId"
         WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND a."deletedAt" IS NULL AND a."placement" = 'LISTED'
    ), live AS MATERIALIZED (
        -- The live pages in a tree the caller reads, index-only.
        SELECT g."id"
          FROM "pm"."Page" g
          LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"
         WHERE g."tenantId" = v_tenant
           AND g."deletedAt" IS NULL
           AND (g."projectId" IS NULL OR (p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND (p_all_projects IS TRUE OR g."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))
    ), candidates AS MATERIALIZED (
        SELECT k."id", k."attachmentId", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM recent k
         WHERE (SELECT count(*) FROM recent) > 2000
        UNION ALL
        SELECT k."id", k."attachmentId", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM (
            SELECT s."id", s."attachmentId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
              FROM matched s
              JOIN live l ON l."id" = s."pageId"
             WHERE (s."commentId" IS NULL
                    OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                                WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
             ORDER BY s."updatedAt" DESC, s."id" DESC
             LIMIT 2001
          ) k
         WHERE (SELECT count(*) FROM recent) <= 2000
    )
    SELECT /* pm:search-definer */ m."attachmentId", m."pageId", m."commentId", m."rank", m."bounded"
      FROM (
        SELECT DISTINCT ON (r."pageId") r."attachmentId", r."pageId", r."commentId",
               ts_rank(r."lexemes", websearch_to_tsquery('pm.pm_bg_en', p_query))::double precision AS "rank",
               r."bounded"
          FROM (
            SELECT k."attachmentId", k."pageId", k."commentId", k."lexemes",
                   (count(*) OVER ()) > 2000 AS "bounded",
                   row_number() OVER (ORDER BY k."updatedAt" DESC, k."id" DESC) AS "recency"
              FROM candidates k
          ) r
         WHERE r."recency" <= 2000
         ORDER BY r."pageId", "rank" DESC, (r."commentId" IS NULL) DESC, r."attachmentId" ASC
      ) m
     ORDER BY m."rank" DESC, m."pageId" ASC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- ─── 4) Ownership and EXECUTE ─────────────────────────────────────

ALTER FUNCTION "pm"."search_attachment_names"(text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_page_attachment_names"(text, boolean, text[], integer) OWNER TO app_search_definer;

REVOKE ALL ON FUNCTION "pm"."search_attachment_names"(text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_page_attachment_names"(text, boolean, text[], integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "pm"."search_attachment_names"(text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_page_attachment_names"(text, boolean, text[], integer) TO app_user;
