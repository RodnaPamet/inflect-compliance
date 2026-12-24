-- Islestone module A11a: search over the PM module's work items (module map;
-- Islestone's sub-phases 2.7b and 2.7f and its decisions 124, 245 and 250;
-- migrations `20261203120000_search_titles`, `20261207120100_search_vectors`,
-- `20261214120000_search_definer_functions` and
-- `20261217120000_search_recent_candidates`, same licensor, in their final
-- form), in the `pm` schema.
--
-- 1) Titles and project names: a trigram and a full-text index each. Both are
--    plaintext already, so indexing them adds no exposure.
-- 2) `SearchVector`: the stored vectors of descriptions and comments.
--    `lexemes` is a PLAINTEXT derivative of two encrypted fields
--    (`WorkItem.description`, `PmComment.body`): the stemmed words of the
--    text, with positions. Islestone's owner decision 124 accepts that these
--    words are readable in the database, its dumps and its backups; the exact
--    text, its punctuation and its stop words stay encrypted. Nothing else is
--    indexed (intake requests, templates and page versions never are).
-- 3) The grants and row-level security of the table, with the
--    module-visibility policy.
-- 4) The owner of the search functions, `app_search_definer`.
-- 5) The five search functions.
--
-- WHY FUNCTIONS (Islestone's decision 245). Under row-level security a
-- full-text, ILIKE or trigram condition cannot be an index condition: those
-- operators are not LEAKPROOF, so the planner applies the policy first and
-- every search reads the workspace's whole index entry. Nothing here marks
-- anything LEAKPROOF and nothing changes a table's row-level security. Each
-- search read is instead one SECURITY DEFINER function:
--
--   - owned by a role that cannot log in, is not a superuser, inherits
--     nothing, is a member of nothing, holds SELECT on exactly the columns
--     the functions read, and is BYPASSRLS, so the planner applies no policy
--     inside the function and may use the index with its operator;
--   - reading the workspace from `app.tenant_id` and whether the module is
--     held from `app.held_modules`, the two settings every module table's
--     policies read, NEVER from an argument; without either it returns no
--     rows, as the policies return none. Islestone has no modules: the second
--     setting is this repository's `module_visibility` policy, which a
--     BYPASSRLS owner would otherwise pass by;
--   - filtering the workspace, `deletedAt` (the item's, and a comment's) and
--     project visibility itself, in its own WHERE;
--   - bounded by a LIMIT parameter clamped to a hard cap in the body;
--   - returning ids and the candidate order or rank only, never text: the
--     caller reads the rows it shows by id, under row-level security;
--   - with a fixed `search_path` and every table named with its schema;
--   - executable by `app_user` alone.
--
-- `tests/guards/pm-search-definer-functions.test.ts` pins each body's hash
-- and `tests/integration/pm-search-definer.test.ts` holds the catalogue.
--
-- Additive: the previous image reads none of it.

-- ─── 1) Titles and project names ──────────────────────────────────
--
-- Live rows only: every search carries that predicate. A query spells the
-- expression exactly, `to_tsvector('pm.pm_bg_en', …)`, for the planner to use
-- the full-text index. Prisma cannot declare a partial or expression index.
CREATE INDEX "WorkItem_search_title_trgm" ON "pm"."WorkItem"
    USING gin ("tenantId", "title" gin_trgm_ops)
    WHERE "deletedAt" IS NULL;
CREATE INDEX "WorkItem_search_title_fts" ON "pm"."WorkItem"
    USING gin ("tenantId", to_tsvector('pm.pm_bg_en', "title"))
    WHERE "deletedAt" IS NULL;
CREATE INDEX "Project_search_name_trgm" ON "pm"."Project"
    USING gin ("tenantId", "name" gin_trgm_ops)
    WHERE "deletedAt" IS NULL;
CREATE INDEX "Project_search_name_fts" ON "pm"."Project"
    USING gin ("tenantId", to_tsvector('pm.pm_bg_en', "name"))
    WHERE "deletedAt" IS NULL;

-- ─── 2) The vectors ───────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."SearchVector" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "commentId" TEXT,
    "lexemes" tsvector NOT NULL,
    "configName" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchVector_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SearchVector_tenantId_workItemId_idx" ON "pm"."SearchVector"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "SearchVector_tenantId_commentId_idx" ON "pm"."SearchVector"("tenantId", "commentId");

-- CreateIndex
CREATE INDEX "SearchVector_tenantId_revision_idx" ON "pm"."SearchVector"("tenantId", "revision");

-- AddForeignKey
ALTER TABLE "pm"."SearchVector" ADD CONSTRAINT "SearchVector_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."SearchVector" ADD CONSTRAINT "SearchVector_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: a comment's vector goes with it (the purge's cascade); a soft
-- delete removes it in the usecase. A description's row (NULL `commentId`) is
-- not checked by this key (MATCH SIMPLE).
ALTER TABLE "pm"."SearchVector" ADD CONSTRAINT "SearchVector_commentId_workItemId_tenantId_fkey" FOREIGN KEY ("commentId", "workItemId", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per source.
CREATE UNIQUE INDEX "SearchVector_one_per_description"
    ON "pm"."SearchVector" ("tenantId", "workItemId") WHERE "commentId" IS NULL;
CREATE UNIQUE INDEX "SearchVector_one_per_comment"
    ON "pm"."SearchVector" ("tenantId", "commentId") WHERE "commentId" IS NOT NULL;

-- The match: tenant-leading (`btree_gin`), and partial on the configuration,
-- which every match names: a vector is only comparable with a query parsed by
-- the configuration that built it.
CREATE INDEX "SearchVector_search_lexemes" ON "pm"."SearchVector"
    USING gin ("tenantId", "lexemes")
    WHERE "configName" = 'pm.pm_bg_en';

-- The walk of Islestone's decision 250: the newest vectors first. `updatedAt`
-- is when the source's text was last written, kept by a rebuild.
CREATE INDEX "SearchVector_search_recent" ON "pm"."SearchVector" ("tenantId", "updatedAt", "id")
    WHERE "configName" = 'pm.pm_bg_en';

-- A row built with any other configuration is refused rather than mis-stemmed.
ALTER TABLE "pm"."SearchVector" ADD CONSTRAINT "SearchVector_config_name"
    CHECK ("configName" = 'pm.pm_bg_en');
ALTER TABLE "pm"."SearchVector" ADD CONSTRAINT "SearchVector_revision_positive"
    CHECK ("revision" >= 1);

-- The liveness checks of a broad match (its item, its comment) read these two
-- narrow partial indexes index-only.
CREATE INDEX "WorkItem_search_live_ids" ON "pm"."WorkItem" ("tenantId", "id") INCLUDE ("projectId") WHERE "deletedAt" IS NULL;
CREATE INDEX "PmComment_search_live_ids" ON "pm"."PmComment" ("tenantId", "id") WHERE "deletedAt" IS NULL;

-- ─── 3) Grants and row-level security ─────────────────────────────
--
-- UPDATE: an edit replaces its row (INSERT … ON CONFLICT DO UPDATE). DELETE: a
-- cleared description and a deleted comment remove theirs.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."SearchVector" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."SearchVector" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."SearchVector" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."SearchVector";
CREATE POLICY tenant_isolation ON "pm"."SearchVector"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."SearchVector";
CREATE POLICY tenant_isolation_insert ON "pm"."SearchVector"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."SearchVector";
CREATE POLICY superuser_bypass ON "pm"."SearchVector"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."SearchVector";
CREATE POLICY module_visibility ON "pm"."SearchVector" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

-- ─── 4) The owner of the search functions ─────────────────────────

-- Roles are per cluster: another database on the same server may have made it.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_search_definer') THEN
        CREATE ROLE app_search_definer NOLOGIN;
    END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL;
END
$$;
-- Converge the attributes whoever made it.
ALTER ROLE app_search_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS CONNECTION LIMIT 0;

GRANT USAGE ON SCHEMA public TO app_search_definer;
GRANT USAGE ON SCHEMA "pm" TO app_search_definer;
-- Exactly the columns the functions read; never a description, a comment's
-- body or anything else.
GRANT SELECT ("id", "tenantId", "projectId", "title", "deletedAt") ON "pm"."WorkItem" TO app_search_definer;
GRANT SELECT ("id", "tenantId", "name", "keyPrefix", "deletedAt", "archivedAt") ON "pm"."Project" TO app_search_definer;
GRANT SELECT ("id", "tenantId", "deletedAt") ON "pm"."PmComment" TO app_search_definer;
GRANT SELECT ("id", "tenantId", "workItemId", "commentId", "lexemes", "configName", "updatedAt") ON "pm"."SearchVector" TO app_search_definer;

-- ─── 5) The search functions ──────────────────────────────────────

-- Titles and keys, for the quick search: a title holding the query (trigram)
-- or all its words (full text), plus the item a typed key resolved to, ordered
-- so the best candidates make the cut. `p_contains` and `p_prefix` are the
-- escaped patterns of `containsPattern` and `prefixPattern`.
CREATE FUNCTION "pm"."search_work_item_titles"(
    p_query text,
    p_contains text,
    p_prefix text,
    p_key_hit_id text,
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
        SELECT w."id",
               row_number() OVER (
                   ORDER BY (w."id" = p_key_hit_id) IS TRUE DESC,
                            (lower(w."title") = lower(p_query)) DESC,
                            (w."title" ILIKE p_prefix) DESC,
                            ts_rank(to_tsvector('pm.pm_bg_en', w."title"), plainto_tsquery('pm.pm_bg_en', p_query)) DESC,
                            public.similarity(w."title", p_query) DESC,
                            w."id" ASC
               ) AS "ordinal"
          FROM "pm"."WorkItem" w
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE w."tenantId" = v_tenant
           AND w."deletedAt" IS NULL
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
           AND (w."title" ILIKE p_contains
                OR to_tsvector('pm.pm_bg_en', w."title") @@ plainto_tsquery('pm.pm_bg_en', p_query)
                OR w."id" = p_key_hit_id)
      ) m
     ORDER BY m."ordinal"
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 100);
END;
$fn$;

-- Titles by their stemmed words, for the list's `q`.
CREATE FUNCTION "pm"."search_work_item_title_words"(
    p_query text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("id" text)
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
    SELECT /* pm:search-definer */ w."id"
      FROM "pm"."WorkItem" w
      JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
     WHERE w."tenantId" = v_tenant
       AND w."deletedAt" IS NULL
       AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
       AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
       AND to_tsvector('pm.pm_bg_en', w."title") @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
     ORDER BY w."id" ASC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- Titles holding the escaped pattern, for the list's `q`. A set, not an
-- order: the caller uses the ids only when fewer than the cap came back.
CREATE FUNCTION "pm"."search_work_item_title_substring"(
    p_contains text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("id" text)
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
    SELECT /* pm:search-definer */ w."id"
      FROM "pm"."WorkItem" w
      JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
     WHERE w."tenantId" = v_tenant
       AND w."deletedAt" IS NULL
       AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
       AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
       AND w."title" ILIKE p_contains
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- Project names and key prefixes, for the quick search.
CREATE FUNCTION "pm"."search_project_names"(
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
        SELECT p."id",
               row_number() OVER (
                   ORDER BY (p."keyPrefix" = upper(p_query)) DESC,
                            (lower(p."name") = lower(p_query)) DESC,
                            (p."name" ILIKE p_prefix) DESC,
                            ts_rank(to_tsvector('pm.pm_bg_en', p."name"), plainto_tsquery('pm.pm_bg_en', p_query)) DESC,
                            public.similarity(p."name", p_query) DESC,
                            p."id" ASC
               ) AS "ordinal"
          FROM "pm"."Project" p
         WHERE p."tenantId" = v_tenant
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR p."id" = ANY (COALESCE(p_project_ids, '{}'::text[])))
           AND (p."name" ILIKE p_contains
                OR to_tsvector('pm.pm_bg_en', p."name") @@ plainto_tsquery('pm.pm_bg_en', p_query)
                OR p."keyPrefix" = upper(p_query))
      ) m
     ORDER BY m."ordinal"
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 100);
END;
$fn$;

-- Descriptions and comments. The candidates are the live, visible vectors
-- matching the query, newest first, at most 2,001 (one past the bound, so a
-- cut is a fact the function holds); the first 2,000 are ranked, each item
-- once with its best source, best first; "bounded" is true on every row when
-- there were more. Every predicate applies BEFORE the bound, so it counts only
-- what the caller may see, and the flag says nothing about anything else.
--
-- Two ways reach the same candidates, chosen by measurement (Islestone's
-- decision 250): in a large workspace and for a dense query the newest 50,000
-- vectors are walked; otherwise every match is read on the vector index and
-- the live, visible items once, each in a materialised step. Every call is
-- planned with its query folded to a constant, and never compiled.
CREATE FUNCTION "pm"."search_item_contents"(
    p_query text,
    p_all_projects boolean,
    p_project_ids text[],
    p_limit integer
)
RETURNS TABLE ("workItemId" text, "commentId" text, "rank" double precision, "bounded" boolean)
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
        -- A large workspace: 100,000 vectors or more (the walk's index,
        -- index-only, at most 100,000 entries read).
        SELECT count(*) >= 100000 AS "large"
          FROM (SELECT s."id" FROM "pm"."SearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 100000) z
    ), dense AS MATERIALIZED (
        -- Do the workspace's 2,000 most recently written vectors hold at
        -- least 100 matches (5 %)? Then the walk below is expected to reach
        -- the bound within its window (2,001 matches in about 40,000 vectors).
        SELECT count(*) >= 100 AS "dense"
          FROM (SELECT s."lexemes" FROM "pm"."SearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 2000) z
         WHERE z."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), recent AS MATERIALIZED (
        -- The walk: the matches among the workspace's 50,000 most recently
        -- written vectors, newest first, stopping at 2,001. Only in a large
        -- workspace (where it reads at most half of it) and for a query dense
        -- among the newest vectors; `sized` is read first, so a small
        -- workspace never reads `dense`.
        SELECT s."id", s."workItemId", s."commentId", s."lexemes", s."updatedAt"
          FROM (SELECT s."id", s."tenantId", s."workItemId", s."commentId", s."lexemes", s."updatedAt"
                  FROM "pm"."SearchVector" s
                 WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
                 ORDER BY s."updatedAt" DESC, s."id" DESC
                 LIMIT 50000) s
          JOIN "pm"."WorkItem" w ON w."id" = s."workItemId" AND w."tenantId" = s."tenantId"
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE (SELECT z."large" FROM sized z) AND (SELECT z."dense" FROM dense z)
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
           AND w."deletedAt" IS NULL
           AND (s."commentId" IS NULL
                OR EXISTS (SELECT 1 FROM "pm"."PmComment" c
                            WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
         ORDER BY s."updatedAt" DESC, s."id" DESC
         LIMIT 2001
    ), matched AS MATERIALIZED (
        -- Every match, on the vector index; read only when the walk did not
        -- reach the bound. Materialised, so no join is planned around it.
        SELECT s."id", s."workItemId", s."commentId", s."lexemes", s."updatedAt"
          FROM "pm"."SearchVector" s
         WHERE s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'
           AND s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)
    ), live AS MATERIALIZED (
        -- The live, visible items, index-only (`WorkItem_search_live_ids`),
        -- hashed once against the matches rather than probed per match.
        SELECT w."id"
          FROM "pm"."WorkItem" w
          JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"
         WHERE w."tenantId" = v_tenant
           AND w."deletedAt" IS NULL
           AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
           AND (p_all_projects IS TRUE OR w."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))
    ), candidates AS MATERIALIZED (
        -- The walk's matches when they reach the bound (anything outside the
        -- window is older than all of them); otherwise the newest live,
        -- visible matches of every match, one past the bound.
        SELECT k."id", k."workItemId", k."commentId", k."lexemes", k."updatedAt"
          FROM recent k
         WHERE (SELECT count(*) FROM recent) > 2000
        UNION ALL
        SELECT k."id", k."workItemId", k."commentId", k."lexemes", k."updatedAt"
          FROM (
            SELECT s."id", s."workItemId", s."commentId", s."lexemes", s."updatedAt"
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
    SELECT /* pm:search-definer */ m."workItemId", m."commentId", m."rank", m."bounded"
      FROM (
        SELECT DISTINCT ON (r."workItemId") r."workItemId", r."commentId",
               ts_rank(r."lexemes", websearch_to_tsquery('pm.pm_bg_en', p_query))::double precision AS "rank",
               r."bounded"
          FROM (
            SELECT k."workItemId", k."commentId", k."lexemes",
                   (count(*) OVER ()) > 2000 AS "bounded",
                   row_number() OVER (ORDER BY k."updatedAt" DESC, k."id" DESC) AS "recency"
              FROM candidates k
          ) r
         WHERE r."recency" <= 2000
         ORDER BY r."workItemId", "rank" DESC, (r."commentId" IS NULL) DESC, r."commentId" ASC
      ) m
     ORDER BY m."rank" DESC, m."workItemId" ASC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), 1000);
END;
$fn$;

-- ─── 6) Ownership and EXECUTE ─────────────────────────────────────

ALTER FUNCTION "pm"."search_work_item_titles"(text, text, text, text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_work_item_title_words"(text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_work_item_title_substring"(text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_project_names"(text, text, text, boolean, text[], integer) OWNER TO app_search_definer;
ALTER FUNCTION "pm"."search_item_contents"(text, boolean, text[], integer) OWNER TO app_search_definer;

REVOKE ALL ON FUNCTION "pm"."search_work_item_titles"(text, text, text, text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_work_item_title_words"(text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_work_item_title_substring"(text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_project_names"(text, text, text, boolean, text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "pm"."search_item_contents"(text, boolean, text[], integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "pm"."search_work_item_titles"(text, text, text, text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_work_item_title_words"(text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_work_item_title_substring"(text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_project_names"(text, text, text, boolean, text[], integer) TO app_user;
GRANT EXECUTE ON FUNCTION "pm"."search_item_contents"(text, boolean, text[], integer) TO app_user;
