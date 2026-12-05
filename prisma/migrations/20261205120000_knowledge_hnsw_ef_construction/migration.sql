-- Vector store recall tuning (D-L4-9, 2026-12-05): rebuild the
-- multilingual-e5-small HNSW index with ef_construction 256 (pgvector's
-- default, which the first build used, is 64). With the search width raised
-- to 400 in src/app-layer/repositories/vector-search-params.ts, the RAG
-- nightly's probe measured recall@10 0.973 against exact search, over the
-- 0.95 floor; at the old settings it measured 0.84. HNSW_BUILD states the same
-- two numbers, and the probe refuses an index built otherwise.
--
-- Not CONCURRENTLY: a migration runs in a transaction. The table holds only
-- what the index has written since production indexing was switched on
-- (2026-12-05), so the rebuild is short. While the index is absent inside the
-- transaction, a search waits on the lock rather than failing. The partial
-- predicate, expression and operator class are the original migration's
-- (20261115190000_knowledge_vector_store), unchanged.

DROP INDEX IF EXISTS "KnowledgeChunkEmbedding_hnsw_multilingual_e5_small_idx";

CREATE INDEX "KnowledgeChunkEmbedding_hnsw_multilingual_e5_small_idx"
    ON "KnowledgeChunkEmbedding"
    USING hnsw (("embedding"::vector(384)) vector_cosine_ops)
    WITH (m = 16, ef_construction = 256)
    WHERE "embeddingModel" = 'intfloat/multilingual-e5-small';
