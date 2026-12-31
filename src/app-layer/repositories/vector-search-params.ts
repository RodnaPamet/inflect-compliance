/**
 * The vector store's search and index-build parameters (vector store Phase
 * 3.2, `docs/ai-architecture/weaviate.md`), in a LEAF module with no imports.
 *
 * They are what the pgvector backend searches with AND part of the retriever
 * revision an evaluation record is keyed by (`services/knowledge-search-revision.ts`),
 * so the revision and the mount gate read them from here rather than loading
 * the backend to learn three numbers. The backend's contract re-exports them
 * (`vector/types.ts`), and `VectorRepository` re-exports them again.
 */

/**
 * At or below this many vectors of a revision, a tenant's search is an EXACT
 * scan of its own rows rather than the shared HNSW index (Phase 3.2).
 *
 * The index is shared by every tenant holding the model, and pgvector filters
 * the tenant AFTER the approximate scan, so a small tenant beside a large one
 * is the case an index serves worst. And the index loses texts that resemble no
 * others in it, whatever its settings: the few Bulgarian policies among
 * thousands of English ones (#6883). An exact scan finds every row.
 *
 * It was 2,000 until 2026-12-28. 50,000 vectors of 384 dimensions are read and
 * compared in 63 to 80 ms, where the floor is 300 ms. Above that the index
 * serves, with the iterative scan below.
 * See docs/implementation-notes/2026-12-28-knowledge-search-reads-every-passage.md.
 */
export const EXACT_SCAN_MAX_ROWS = 50_000;

/**
 * The HNSW search parameters every indexed search runs with, set per
 * transaction (pgvector 0.8). `relaxed_order` keeps reading the index until
 * `k` rows survive the tenant filter, possibly slightly out of distance order,
 * which the outer query's sort puts right; `MAX_SCAN_TUPLES` bounds how far it
 * reads (pgvector's own default, stated rather than inherited, because it is
 * part of the retriever revision an evaluation record is keyed by); and
 * `EF_SEARCH` is the candidate list per step, at least `k`.
 *
 * `efSearch` is 400, not pgvector's 40 (2026-12-05, with the rebuild below):
 * the RAG nightly's probe measured recall@10 0.84 at 40 against D-L4-9's 0.95
 * floor, and 0.973 at 400 on the `ef_construction` 256 index, p95 12.5 ms on a
 * CI runner against the 300 ms floor. See
 * docs/implementation-notes/2026-12-05-hnsw-recall-tuning.md.
 */
export const HNSW_SEARCH = {
    iterativeScan: 'relaxed_order',
    maxScanTuples: 20_000,
    efSearch: 400,
} as const;

/**
 * The HNSW build parameters of the partial indexes the migrations create
 * (`20261205120000_knowledge_hnsw_ef_construction`: `m` 16, pgvector's
 * default, and `ef_construction` 256, up from the default 64 the index was
 * first built with). Stated here because they are part of the retriever
 * revision; a migration that rebuilds an index with others changes this in
 * the same diff, and the RAG probe refuses an index built otherwise.
 */
export const HNSW_BUILD = { m: 16, efConstruction: 256 } as const;
