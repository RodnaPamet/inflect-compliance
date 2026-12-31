/**
 * THE RETRIEVER REVISION `search_knowledge` RUNS — what its evaluation record
 * must be keyed by (vector store Phase 3.5, `docs/ai-architecture/weaviate.md`;
 * the record format is `src/lib/ai/evals/rag-record.ts`, Ragas Phase 0.6).
 *
 * Pure: every term is a constant of this build or an argument. The two
 * deployment terms — which embedding model, at how many dimensions — come from
 * the embedding route the operator configured (`AI_EMBED_LOCAL_MODEL`,
 * `AI_EMBED_LOCAL_DIMENSIONS`), passed in by the caller, so the mount gate, the
 * query path and the Ragas harness all derive the SAME revision from the same
 * function rather than each spelling it.
 *
 *   embeddingModel  the route's model id (never the provider id: where a model
 *                   runs is not part of what it is)
 *   dimensions      the route's dimension count
 *   rerankModel     the deployment's rerank route's model (`AI_RERANK_LOCAL_MODEL`,
 *                   `deploymentRerankModel()`), or null while none is
 *                   configured (Retriever Phase 2.2). An ARGUMENT, like the
 *                   parser term: configuring a reranker is a new revision, so
 *                   the gate refuses until a record measured with it lands
 *   chunker         the index job's chunkers: `paragraph@1` while no parser
 *                   is configured, and with one also `sections@1` under the
 *                   parser's backend, version and table-stitch rule
 *                   (document parsing Phase 2.3, `knowledgeIndexChunkerRevision`).
 *                   The parser term is an ARGUMENT (`deploymentParserRevision()`
 *                   in production), never read here
 *   k               `KNOWLEDGE_RETRIEVAL_K`: every search ranks this many and
 *                   returns the first `k` the caller asked for, so any smaller
 *                   `k` is a prefix of exactly what the record measured. With a
 *                   reranker the store is asked for `KNOWLEDGE_RERANK_POOL`
 *                   first, and the cross-encoder ranks that pool down to `k`
 *                   (`knowledgeRetrievalDepth`)
 *   indexParams     the HNSW index as the store searches it: cosine, the build
 *                   parameters of the migration, and the per-transaction search
 *                   settings (`HNSW_SEARCH`)
 *
 * The store's EXACT path for a tenant at or below `EXACT_SCAN_MAX_ROWS` is not
 * in the key: it changes recall only upwards (to 1), and the record's
 * `indexParams` names one method. The floor probe pins `strategy: 'index'` so
 * what the record measures is the index, not the exact scan a seed-sized
 * tenant would otherwise get.
 *
 * @module app-layer/services/knowledge-search-revision
 */
import { HNSW_BUILD, HNSW_SEARCH } from '@/app-layer/repositories/vector-search-params';
import type { RetrieverRevision } from '@/lib/ai/embeddings/revision';
import { knowledgeIndexChunkerRevision } from '@/lib/knowledge/section-chunker';
import type { ModuleKnowledgeTool } from '@/lib/modules/knowledge-tools';

/** The most hits `search_knowledge` returns in one call, and the bound on its `k` argument. */
export const KNOWLEDGE_SEARCH_MAX_K = 20;

/** `k` when the caller names none. */
export const KNOWLEDGE_SEARCH_DEFAULT_K = 5;

/**
 * How many hits every search retrieves before the caller's `k` is applied —
 * the revision's `k`. Equal to the maximum, so a call at any `k` reads a
 * prefix of the same ranking the record evaluated.
 */
export const KNOWLEDGE_RETRIEVAL_K = KNOWLEDGE_SEARCH_MAX_K;

/**
 * How many dense hits a search hands the reranker (Retriever Phase 2.2): 30,
 * the smallest pool whose recall stays inside D-L4-3's 0.05 margin of a pool of
 * 50 on the 400-case benchmark set, overall and on the Bulgarian questions.
 * It was 50 until 2026-12-31, which the production VM took 16.4 s to re-order,
 * past the seam's 15 s deadline (D-L4-10). It never exceeds
 * `MAX_RERANK_PASSAGES`, the most a reranker is ever sent.
 *
 * The pool is NOT a term of the retriever revision: changing it opens and
 * closes no gate, so the next evaluation run is what measures it end to end.
 */
export const KNOWLEDGE_RERANK_POOL = 30;

/**
 * How deep the store is asked: the revision's `k` without a reranker, the
 * rerank pool with one. `searchKnowledge`, the Ragas probe's ANN arm and the
 * revision's `efSearch` all read it, so they cannot disagree.
 */
export function knowledgeRetrievalDepth(rerankModel: string | null): number {
    return rerankModel === null ? KNOWLEDGE_RETRIEVAL_K : KNOWLEDGE_RERANK_POOL;
}

/**
 * How many passages a MODULE's search by meaning retrieves (Islestone 6.5c):
 * the store's own bound (`MAX_SEARCH_K`), since several may be of one record,
 * which is shown once. `searchModuleKnowledge` asks for it, whatever its
 * caller shows.
 */
export const MODULE_RETRIEVAL_K = 50;

/** The embedding route's two facts the revision names. */
export interface EmbeddingRouteFacts {
    readonly model: string;
    readonly dimensions: number;
}

/**
 * The revision for an embedding route, a parser revision (`null` = no parser
 * configured) and a rerank model (`null` = no reranker). All three are
 * required: the mount gate, the query path and the Ragas harness must each say
 * which parser and which reranker they mean.
 */
export function knowledgeRetrieverRevision(
    route: EmbeddingRouteFacts,
    parserRevision: string | null,
    rerankModel: string | null,
): RetrieverRevision {
    return {
        embeddingModel: route.model,
        dimensions: route.dimensions,
        rerankModel,
        chunker: knowledgeIndexChunkerRevision(parserRevision),
        k: KNOWLEDGE_RETRIEVAL_K,
        indexParams: indexParamsAt(knowledgeRetrievalDepth(rerankModel)),
    };
}

/** The store's HNSW index as it is searched for `depth` passages. */
function indexParamsAt(depth: number): RetrieverRevision['indexParams'] {
    return {
        method: 'hnsw',
        distance: 'cosine',
        m: HNSW_BUILD.m,
        efConstruction: HNSW_BUILD.efConstruction,
        // The store sets ef_search to at least the depth it is asked for (`pgvector-store.ts`).
        efSearch: Math.max(HNSW_SEARCH.efSearch, depth),
        iterativeScan: HNSW_SEARCH.iterativeScan,
        maxScanTuples: HNSW_SEARCH.maxScanTuples,
    };
}

/**
 * The revision of a MODULE's search by meaning (`searchModuleKnowledge`), which
 * its evaluation record is keyed by (Islestone 6.5d). It is never
 * `search_knowledge`'s: the module says how its texts are made into passages,
 * whatever parser is configured, no reranker orders them, the search goes
 * `MODULE_RETRIEVAL_K` deep and reads every passage the caller may see (6.5e: a
 * module's rows have no index), and it answers nothing below the module's
 * `minSimilarity`. So neither search's record can open the other's gate.
 */
export function moduleRetrieverRevision(
    route: EmbeddingRouteFacts,
    { chunker, minSimilarity }: Pick<ModuleKnowledgeTool, 'chunker' | 'minSimilarity'>,
): RetrieverRevision & { readonly minSimilarity: number } {
    return {
        embeddingModel: route.model,
        dimensions: route.dimensions,
        rerankModel: null,
        chunker,
        k: MODULE_RETRIEVAL_K,
        indexParams: { method: 'exact', distance: 'cosine' },
        minSimilarity,
    };
}
