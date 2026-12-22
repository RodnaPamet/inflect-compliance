-- Islestone module A11d: search over pages (module map; Islestone's sub-phases
-- 4.1a and 4.1f to 4.1g and its owner decision 347; migrations
-- `20261230120000_pages`, whose title indexes and function A24 left out for
-- want of the configuration, and `20270107120000_page_search_vectors`, same
-- licensor), in the `pm` schema.
--
-- 1) The page tree's title indexes: a trigram and a full-text index.
-- 2) `PageSearchVector`: the stored vectors of page bodies
--    (`PageContent.plainText`) and page comments (`PmComment.body`). `lexemes`
--    is a PLAINTEXT derivative of both, which Islestone's decision 347 accepts
--    as its decision 124 does for work items. Page versions are never indexed.
-- 3) Its grants and row-level security, with the module-visibility policy, and
--    the columns the search functions' owner reads.
-- 4) `search_page_titles` and `search_page_contents`, on the pattern of
--    `20270116100100_pm_search_vectors` (its header says why functions).
--
-- Rows are written only by `PageSearchVectorRepository`: the collaboration
-- server's store path and the page comment usecases, in the transaction that
-- writes the text, and the `pm-search-index-rebuild` job. The page, the comment
-- and the workspace cascade, so a purge takes the vectors with the text.
--
-- Additive: the previous image reads none of it.

-- ─── 1) Titles ────────────────────────────────────────────────────

CREATE INDEX "Page_search_title_trgm" ON "pm"."Page"
    USING gin ("tenantId", "title" gin_trgm_ops)
    WHERE "deletedAt" IS NULL;
CREATE INDEX "Page_search_title_fts" ON "pm"."Page"
    USING gin ("tenantId", to_tsvector('pm.pm_bg_en', "title"))
    WHERE "deletedAt" IS NULL;

-- ─── 2) The vectors ───────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."PageSearchVector" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "commentId" TEXT,
    "lexemes" tsvector NOT NULL,
    "configName" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PageSearchVector_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PageSearchVector_tenantId_pageId_idx" ON "pm"."PageSearchVector"("tenantId", "pageId");

-- CreateIndex
CREATE INDEX "PageSearchVector_tenantId_commentId_idx" ON "pm"."PageSearchVector"("tenantId", "commentId");

-- CreateIndex
CREATE INDEX "PageSearchVector_tenantId_revision_idx" ON "pm"."PageSearchVector"("tenantId", "revision");

-- AddForeignKey
ALTER TABLE "pm"."PageSearchVector" ADD CONSTRAINT "PageSearchVector_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageSearchVector" ADD CONSTRAINT "PageSearchVector_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a comment's row is of a comment on the same page and goes with
-- it; a soft delete removes it in the usecase. A body's row (NULL `commentId`)
-- is not checked by this key (MATCH SIMPLE).
ALTER TABLE "pm"."PageSearchVector" ADD CONSTRAINT "PageSearchVector_commentId_pageId_tenantId_fkey" FOREIGN KEY ("commentId", "pageId", "tenantId") REFERENCES "pm"."PmComment"("id", "pageId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per source.
CREATE UNIQUE INDEX "PageSearchVector_one_per_body"
    ON "pm"."PageSearchVector" ("tenantId", "pageId") WHERE "commentId" IS NULL;
CREATE UNIQUE INDEX "PageSearchVector_one_per_comment"
    ON "pm"."PageSearchVector" ("tenantId", "commentId") WHERE "commentId" IS NOT NULL;

-- The match and the walk, as `SearchVector`'s.
CREATE INDEX "PageSearchVector_search_lexemes" ON "pm"."PageSearchVector"
    USING gin ("tenantId", "lexemes")
    WHERE "configName" = 'pm.pm_bg_en';
CREATE INDEX "PageSearchVector_search_recent" ON "pm"."PageSearchVector" ("tenantId", "updatedAt", "id")
    WHERE "configName" = 'pm.pm_bg_en';

ALTER TABLE "pm"."PageSearchVector" ADD CONSTRAINT "PageSearchVector_config_name"
    CHECK ("configName" = 'pm.pm_bg_en');
ALTER TABLE "pm"."PageSearchVector" ADD CONSTRAINT "PageSearchVector_revision_positive"
    CHECK ("revision" >= 1);

-- The full match's liveness check reads the workspace's live pages index-only.
CREATE INDEX "Page_search_live_ids" ON "pm"."Page" ("tenantId", "id") INCLUDE ("projectId") WHERE "deletedAt" IS NULL;

-- The rebuild's two walks read only their own rows: the stored projections in
-- page id order, and the live page comments in id order.
-- DropIndex
DROP INDEX "pm"."PageContent_tenantId_idx";

-- CreateIndex
CREATE INDEX "PageContent_tenantId_pageId_idx" ON "pm"."PageContent"("tenantId", "pageId");

CREATE INDEX "PmComment_page_search_live_ids" ON "pm"."PmComment" ("tenantId", "id") WHERE "pageId" IS NOT NULL AND "deletedAt" IS NULL;

-- ─── 3) Grants and row-level security ─────────────────────────────
--
-- UPDATE: an edit replaces its row (INSERT … ON CONFLICT DO UPDATE). DELETE: an
-- emptied body and a deleted comment remove theirs.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."PageSearchVector" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."PageSearchVector" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PageSearchVector" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."PageSearchVector";
CREATE POLICY tenant_isolation ON "pm"."PageSearchVector"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."PageSearchVector";
CREATE POLICY tenant_isolation_insert ON "pm"."PageSearchVector"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."PageSearchVector";
CREATE POLICY superuser_bypass ON "pm"."PageSearchVector"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."PageSearchVector";
CREATE POLICY module_visibility ON "pm"."PageSearchVector" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

-- Exactly the columns the two functions read; never a page's content. The role
-- already reads the comments' and projects' columns they need.
GRANT SELECT ("id", "tenantId", "projectId", "title", "deletedAt") ON "pm"."Page" TO app_search_definer;
GRANT SELECT ("id", "tenantId", "pageId", "commentId", "lexemes", "configName", "updatedAt") ON "pm"."PageSearchVector" TO app_search_definer;

-- ─── 4) The search functions ──────────────────────────────────────

-- Live page titles holding the query (trigram) or all its words (full text), in
-- a tree the caller reads: the workspace's, or a live, unarchived, visible
-- project's.
CREATE FUNCTION "pm"."search_page_titles"(
    p_query text,
    p_contains text,
    p_prefix text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("id" text, "ordinal" integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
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
    SELECT /* pm:search-definer */ m."id", m."ordinal"::integer
      FROM (
        SELECT g."id",
               row_number() OVER (
                   ORDER BY (lower(g."title") = lower(p_query)) DESC,
                            (g."title" ILIKE p_prefix) DESC,
                            ts_rank(to_tsvector('pm.pm_bg_en', g."title"), plainto_tsquery('pm.pm_bg_en', p_query)) DESC,
                            public.similarity(g."title", p_query) DESC,
                            g."id" ASC
               ) AS "ordinal"
          FROM "pm"."Page" g
          LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"
         WHERE g."tenantId" = v_tenant
           AND g."deletedAt" IS NULL
           AND (g."projectId" IS NULL OR (p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND (p_all_projects IS TRUE OR g."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))
           AND (g."title" ILIKE p_contains
                OR to_tsvector('pm.pm_bg_en', g."title") @@ plainto_tsquery('pm.pm_bg_en', p_query))
      ) m
     ORDER BY m."ordinal"
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 100);
END;
$fn$;

-- Page bodies and page comments, bounded as `search_item_contents` is: every
-- predicate applies before the bound, and the newest 2,000 matches are ranked,
-- each page once with its best source.
CREATE FUNCTION "pm"."search_page_contents"(
    p_query text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("pageId" text, "commentId" text, "rank" double precision, "bounded" boolean)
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
        -- A large workspace: 100,000 page vectors or more (the walk's index,
        -- index-only, at most 100,000 entries read).
        SELECT count(*) >= 100000 AS "large"
          FROM (SELECT s."id" FROM "pm"."PageSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 100000) z
    ), dense AS MATERIALIZED (
        -- Do the workspace's 2,000 most recently written page vectors hold
        -- at least 100 matches (5 %)?
        SELECT count(*) >= 100 AS "dense"
          FROM (SELECT s."lexemes" FROM "pm"."PageSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 2000) z
         WHERE z."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), recent AS MATERIALIZED (
        -- The walk: the matches among the workspace's 50,000 most recently
        -- written page vectors, newest first, stopping at 2,001; only in a
        -- large workspace and for a query dense among the newest vectors.
        SELECT s."id", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM (SELECT s."id", s."tenantId", s."pageId", s."commentId", s."lexemes", s."updatedAt"
                  FROM "pm"."PageSearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 50000) s
          JOIN "pm"."Page" g ON g."id" = s."pageId" AND g."tenantId" = s."tenantId"
          LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"
         WHERE (SELECT z."large" FROM sized z) AND (SELECT z."dense" FROM dense z)
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND g."deletedAt" IS NULL
           AND (s."commentId" IS NULL
                OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                            WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
           AND (g."projectId" IS NULL OR (p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND (p_all_projects IS TRUE OR g."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))
         ORDER BY s."updatedAt" DESC, s."id" DESC
         LIMIT 2001
    ), matched AS MATERIALIZED (
        -- Every match, on the vector index; read only when the walk did not
        -- reach the bound. Materialised, so no join is planned around it.
        SELECT s."id", s."pageId", s."commentId", s."lexemes", s."updatedAt"
          FROM "pm"."PageSearchVector" s
         WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), live AS MATERIALIZED (
        -- The live pages in a tree the caller reads, index-only
        -- (`Page_search_live_ids`), hashed once against the matches.
        SELECT g."id"
          FROM "pm"."Page" g
          LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"
         WHERE g."tenantId" = v_tenant
           AND g."deletedAt" IS NULL
           AND (g."projectId" IS NULL OR (p."deletedAt" IS NULL AND p."archivedAt" IS NULL AND (p_all_projects IS TRUE OR g."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))
    ), candidates AS MATERIALIZED (
        -- The walk's matches when they reach the bound; otherwise the newest
        -- live, readable matches of every match, one past the bound.
        SELECT k."id", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM recent k
         WHERE (SELECT count(*) FROM recent) > 2000
        UNION ALL
        SELECT k."id", k."pageId", k."commentId", k."lexemes", k."updatedAt"
          FROM (
            SELECT s."id", s."pageId", s."commentId", s."lexemes", s."updatedAt"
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
    SELECT /* pm:search-definer */ m."pageId", m."commentId", m."rank", m."bounded"
      FROM (
        SELECT DISTINCT ON (r."pageId") r."pageId", r."commentId",
               ts_rank(r."lexemes", websearch_to_tsquery('pm.pm_bg_en', p_query))::double precision AS "rank",
               r."bounded"
          FROM (
            SELECT k."pageId", k."commentId", k."lexemes",
                   (count(*) OVER ()) > 2000 AS "bounded",
                   row_number() OVER (ORDER BY k."updatedAt" DESC, k."id" DESC) AS "recency"
              FROM candidates k
          ) r
         WHERE r."recency" <= 2000
         ORDER BY r."pageId", "rank" DESC, (r."commentId" IS NULL) DESC, r."commentId" ASC
      ) m
     ORDER BY m."rank" DESC, m."pageId" ASC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- ─── 5) Ownership and EXECUTE ─────────────────────────────────────

ALTER FUNCTION "pm"."search_page_titles"(text, text, text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_page_contents"(text, boolean, text[], integer) OWNER TO app_search_definer;

REVOKE ALL ON FUNCTION "pm"."search_page_titles"(text, text, text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_page_contents"(text, boolean, text[], integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "pm"."search_page_titles"(text, text, text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_page_contents"(text, boolean, text[], integer) TO app_user;
