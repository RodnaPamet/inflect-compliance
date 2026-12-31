-- The knowledge store learns whose a passage is (Islestone module 6.5a).
--
-- A chunk of a granted module (CRM, ERP or PM) will name the module in
-- "sourceModule" and the module's own scope in "moduleScopeId" (for PM, a
-- project's id; the Platform does not know that). NULL is a chunk of no module,
-- which is every row today. A RESTRICTIVE row policy hides a module's rows from a
-- transaction that does not hold the module, as on Task and AutomationRule.
--
-- NOTHING WRITES A MODULE'S ROW YET. This release only reads: the build before
-- it searches every vector as if it were GRC's, so the writer comes in a later
-- release, once no container of that build is left.
--
-- ADDITIVE. Two nullable columns with no default (no rewrite), a CHECK every
-- existing row satisfies, a policy that admits every existing row, and new
-- indexes beside the old ones. The build before this one names neither column
-- and goes on as it does, during the migration and after it.
--
-- STATEMENT BY STATEMENT. `prisma migrate deploy` (7.10) sends each statement
-- outside a transaction, so a lock is held for its own statement only, and the
-- two tables are never locked together. They must not be: a search of the build
-- before this one reads the embeddings and then the chunks, an index run
-- deletes chunks and then, by cascade, their embeddings, so a transaction that
-- altered both could meet one of the two in a deadlock whatever its order. It
-- also means a failure leaves what came before it, so every statement can be
-- run again.

-- ─── The columns ───────────────────────────────────────────────────────────

-- AlterTable. A scope is a module's: a row of no module has none.
ALTER TABLE "KnowledgeChunk"
    ADD COLUMN IF NOT EXISTS "sourceModule" "GrantedModule",
    ADD COLUMN IF NOT EXISTS "moduleScopeId" TEXT,
    DROP CONSTRAINT IF EXISTS "KnowledgeChunk_moduleScopeId_check",
    ADD CONSTRAINT "KnowledgeChunk_moduleScopeId_check"
        CHECK ("moduleScopeId" IS NULL OR "sourceModule" IS NOT NULL);

-- The embedding table carries its chunk's two values itself: a partial index,
-- and a filter evaluated inside the vector scan, can only read the columns of
-- the table they are on. The store copies them from the chunk on every write
-- (src/app-layer/repositories/vector/pgvector-store.ts).
ALTER TABLE "KnowledgeChunkEmbedding"
    ADD COLUMN IF NOT EXISTS "sourceModule" "GrantedModule",
    ADD COLUMN IF NOT EXISTS "moduleScopeId" TEXT,
    DROP CONSTRAINT IF EXISTS "KnowledgeChunkEmbedding_moduleScopeId_check",
    ADD CONSTRAINT "KnowledgeChunkEmbedding_moduleScopeId_check"
        CHECK ("moduleScopeId" IS NULL OR "sourceModule" IS NOT NULL);

-- ─── A module's rows follow the module ─────────────────────────────────────
-- As 20261219200000_crm_automation_rules: a module's row is visible to, and
-- writable by, an app_user transaction only while it binds that module in
-- app.held_modules; a row of no module always.
DROP POLICY IF EXISTS module_visibility ON "KnowledgeChunk";
CREATE POLICY module_visibility ON "KnowledgeChunk" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

DROP POLICY IF EXISTS module_visibility ON "KnowledgeChunkEmbedding";
CREATE POLICY module_visibility ON "KnowledgeChunkEmbedding" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR "sourceModule" IS NULL
           OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

-- ─── The indexes ───────────────────────────────────────────────────────────
-- Not CONCURRENTLY: the table is small, and a build that waits for every open
-- transaction (the nightly dump is one) would hold the container's start.
-- A build takes a SHARE lock: searches go on, a write of a vector waits.

-- CreateIndex. "How many vectors may this search read", and the exact scan of
-- few. "sourceModule" stands before "moduleScopeId" so that a search of no module
-- reads its own entries and none of a module's.
CREATE INDEX IF NOT EXISTS "KnowledgeChunkEmbedding_tenantId_embeddingModel_sourceModul_idx"
    ON "KnowledgeChunkEmbedding"("tenantId", "embeddingModel", "sourceModule", "moduleScopeId");

-- TWO GRAPHS IN PLACE OF ONE. pgvector applies a WHERE clause after the
-- approximate scan, and one scan reads a bounded number of rows. In one graph a
-- module's hundred thousand comments would use up that number before a search
-- reached a workspace's hundred policy passages. So the rows of no module and
-- the rows of a module are indexed apart, and each search names its kind, which
-- is what makes its index usable. Expression, operator class and build
-- parameters are those of the index they follow
-- (20261205120000_knowledge_hnsw_ef_construction), so the retriever revision,
-- and with it the committed evaluation record, stands.
--
-- THE FIRST INDEX STAYS. A container of the build before this one names neither
-- kind, so it needs the graph over both until it is gone. The release that
-- writes the first module row drops it.
--
-- ONE PROCESS. Once the table is about 8 MB (some 5,000 vectors) pgvector
-- builds with parallel workers, and asks for a shared memory segment as large
-- as maintenance_work_mem. A Postgres container has 64 MB of shared memory
-- unless it is given more, which the production one is not, and the build then
-- FAILS ("could not resize shared memory segment"), and the deployment with
-- it. The transaction is what gives SET LOCAL something to hold to.
BEGIN;
SET LOCAL max_parallel_maintenance_workers = 0;

CREATE INDEX IF NOT EXISTS "KnowledgeChunkEmbedding_hnsw_e5_small_no_module_idx"
    ON "KnowledgeChunkEmbedding"
    USING hnsw (("embedding"::vector(384)) vector_cosine_ops)
    WITH (m = 16, ef_construction = 256)
    WHERE "embeddingModel" = 'intfloat/multilingual-e5-small' AND "sourceModule" IS NULL;

CREATE INDEX IF NOT EXISTS "KnowledgeChunkEmbedding_hnsw_e5_small_module_idx"
    ON "KnowledgeChunkEmbedding"
    USING hnsw (("embedding"::vector(384)) vector_cosine_ops)
    WITH (m = 16, ef_construction = 256)
    WHERE "embeddingModel" = 'intfloat/multilingual-e5-small' AND "sourceModule" IS NOT NULL;
COMMIT;

-- A new column has no statistics, and Postgres then takes one row in 200 to be
-- NULL. The first searches of this build would be planned for a table 200 times
-- smaller than it is, away from the index above.
ANALYZE "KnowledgeChunk";
ANALYZE "KnowledgeChunkEmbedding";
