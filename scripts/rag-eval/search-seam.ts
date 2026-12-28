/**
 * The ONE place the Ragas retrieval stage meets the search it measures
 * (Ragas Phase 1, `docs/ai-architecture/ragas.md` 1.2; vector store Phase 3,
 * `docs/ai-architecture/weaviate.md` 3.5-3.6).
 *
 * Four facts, each read from the product rather than spelled here:
 *
 *   productQuery       the store query `searchKnowledge` issues for the
 *                      probe's context: `knowledgeVectorQuery`, the product's
 *                      own function — the revision's depth
 *                      (`KNOWLEDGE_RETRIEVAL_K`, 20) over every source model
 *                      the caller may read, measured by a record already or
 *                      not (the run is what measures them; the record states
 *                      the ones its corpus held as `corpusSources`). The probe times that 20-deep call,
 *                      keeps its first 10 (recall@10, D-L4-9 as amended
 *                      2026-11-16) and compares them with the exact top 10 of
 *                      the same tenant under the same filter.
 *   annQuery           how the probe's ANN arm asks `VectorRepository.search`:
 *                      the product's query with `strategy: 'index'`, the path
 *                      the product takes above the exact-scan threshold. The
 *                      store's default (`auto`) takes
 *                      an EXACT scan for a tenant of at most
 *                      `EXACT_SCAN_MAX_ROWS` vectors and falls back to one when
 *                      the index comes up short, either of which would make
 *                      recall 1 by construction. Pinned to the index, the arm
 *                      measures the index and nothing else. A module's search has
 *                      no index (6.5e): there the arm is the product's call as it
 *                      is, and what it can still fail is the latency.
 *   searchSettings     the per-transaction HNSW settings the store's indexed
 *                      search runs under at depth `k`: `HNSW_SEARCH`
 *                      (`vector-search-params.ts`), with `ef_search` at least
 *                      `k` as the store sets it. The probe applies the same
 *                      ones to read each question's plan, and they are part of
 *                      the revision.
 *   retrieverRevision  what the record is keyed by:
 *                      `knowledgeRetrieverRevision({ model, dimensions })`
 *                      (`services/knowledge-search-revision.ts`), the function
 *                      the `search_knowledge` mount gate keys its records by,
 *                      so a record this stage writes is found by the gate it
 *                      is meant to open. The probe no longer states a `k` of
 *                      its own: the revision's is `KNOWLEDGE_RETRIEVAL_K`.
 *
 * WHICH search a run measures follows from its set (`searchMeasuredBy`): the
 * product's `search_knowledge`, or for a set about the texts of projects the PM
 * module's search by meaning (Islestone module 6.5d), whose tool
 * `pm_find_related` the same gate opens. The four facts are then the module's:
 * its own query (`moduleVectorQuery`: 50 deep, over all its sources, narrowed to
 * the caller's projects), asked as the tenant's owner because those projects are
 * the caller's; and its own revision (`moduleRetrieverRevision`: no reranker,
 * no parser, and the similarity floor). Below them everything is one stage.
 *
 * `tests/unit/rag-eval-gate-agreement.test.ts` builds this revision and the
 * gate's for the same route and holds them equal, holds the settings the
 * probe reads its plans under to the ones the revision states, and holds the
 * probe's query to the one `searchKnowledge` actually sends the store. And whatever
 * this file says, `probe.ts` refuses a run whose questions were not planned
 * the way the revision states (`assertPlansMatchRevision`), so a revision that
 * says `hnsw` can never be carried by exact plans.
 */
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { mayReadPagesByTool } from '@/app-layer/policies/pm/page';
import { HNSW_SEARCH } from '@/app-layer/repositories/vector-search-params';
import type { VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import { indexContext } from '@/app-layer/services/knowledge-index';
import { knowledgeRetrievalDepth, knowledgeRetrieverRevision, MODULE_RETRIEVAL_K, moduleRetrieverRevision, type EmbeddingRouteFacts } from '@/app-layer/services/knowledge-search-revision';
import { KNOWLEDGE_SOURCE_MODELS } from '@/app-layer/services/knowledge-sources';
import type { RequestContext } from '@/app-layer/types';
import { knowledgeVectorQuery } from '@/app-layer/usecases/knowledge-search';
import { moduleVectorQuery } from '@/app-layer/usecases/module-knowledge-search';
import { searchableProjects } from '@/app-layer/usecases/pm/related';
import { deploymentRerankModel } from '@/lib/ai/embeddings';
import type { RagEvaluationRecord, RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { SEARCH_KNOWLEDGE_TOOL } from '@/lib/mcp/knowledge-search-descriptor';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_KNOWLEDGE } from '@/lib/modules/knowledge-sources';
import { pmKnowledgeTool } from '@/lib/modules/pm/knowledge-tool';

import { corpusOwnerContext } from './asker';
import { asksAboutProjects } from './project-sources';

type RetrieverRevision = RagEvaluationRecord['retrieverRevision'];

export interface SearchSettings {
    readonly iterativeScan: 'strict_order' | 'relaxed_order';
    readonly efSearch: number;
    /** null: the store leaves `hnsw.max_scan_tuples` at the server's value, which the probe reads. */
    readonly maxScanTuples: number | null;
}

/**
 * The store query `searchKnowledge` would send for this context, model,
 * question vector and rerank model. With a reranker it is the rerank pool's
 * depth: the probe measures the DENSE stage the reranker is handed, and its
 * recall@10 reads the first 10 of that call, so D-L4-9's floor stays a
 * statement about the index whatever ranks after it.
 */
export function productQuery(
    ctx: RequestContext,
    embeddingRevision: string,
    embedding: readonly number[],
    rerankModel: string | null,
): VectorSearchQuery {
    return knowledgeVectorQuery(ctx, embeddingRevision, embedding, rerankModel, KNOWLEDGE_SOURCE_MODELS);
}

/** The ANN arm's query: the product's, on the index path, never an exact shortcut. A module's rows have no index, so theirs is the product's own. */
export function annQuery(q: VectorSearchQuery): VectorSearchQuery {
    return q.moduleRows ? q : { ...q, strategy: 'index' };
}

/** The settings `VectorRepository.search` applies to an indexed search at depth `k`. */
export function searchSettings(k: number): SearchSettings {
    return {
        iterativeScan: HNSW_SEARCH.iterativeScan,
        efSearch: Math.max(HNSW_SEARCH.efSearch, k),
        maxScanTuples: HNSW_SEARCH.maxScanTuples,
    };
}

/** The revision a record is keyed by: the one the mount gate compares, for the embedding route the probe ran. */
export function retrieverRevision(route: EmbeddingRouteFacts, rerankModel: string | null): RetrieverRevision {
    return knowledgeRetrieverRevision(route, deploymentParserRevision(), rerankModel);
}

/** The search a run measures: its tool, its sources, its revision, and its store query for one tenant. */
export interface MeasuredSearch {
    /** The tool a passing record of the run opens. */
    readonly tool: string;
    /** The module whose search it is; undefined: `search_knowledge`. */
    readonly module?: GrantedModuleId;
    /** The index sources it may read, in the order a record lists them. */
    readonly sources: readonly string[];
    /** How many passages the product asks the store for. */
    readonly depth: number;
    revision(route: EmbeddingRouteFacts): RetrieverRevision;
    /** The caller the tenant is searched as, and the product's store query for them. */
    open(tenant: { readonly id: string; readonly slug: string }): Promise<{
        readonly ctx: RequestContext;
        query(embeddingRevision: string, embedding: readonly number[]): VectorSearchQuery;
    }>;
}

/** `search_knowledge`, with the reranker this deployment has. */
function knowledgeSearch(): MeasuredSearch {
    const rerankModel = deploymentRerankModel();
    return {
        tool: SEARCH_KNOWLEDGE_TOOL,
        sources: KNOWLEDGE_SOURCE_MODELS,
        depth: knowledgeRetrievalDepth(rerankModel),
        revision: (route) => retrieverRevision(route, rerankModel),
        async open(tenant) {
            const ctx = indexContext(tenant.id);
            return { ctx, query: (embeddingRevision, embedding) => productQuery(ctx, embeddingRevision, embedding, rerankModel) };
        },
    };
}

/** The PM module's search by meaning, as `pm_find_related` asks it for a person who asks the assistant. */
const projectsSearch: MeasuredSearch = {
    tool: pmKnowledgeTool.name,
    module: 'PM',
    sources: MODULE_KNOWLEDGE.PM!.sources.map((s) => s.name),
    depth: MODULE_RETRIEVAL_K,
    revision: (route) => moduleRetrieverRevision(route, pmKnowledgeTool),
    async open(tenant) {
        const owner = await corpusOwnerContext(tenant, 'rag-eval-probe', 'search');
        if (!owner.ok) throw new Error(`rag-eval: ${owner.detail}`);
        const { ctx } = owner;
        const rows = { module: 'PM' as const, scopes: await searchableProjects(ctx), unscoped: mayReadPagesByTool(ctx, { askedInAssistant: true }) };
        const sources = MODULE_KNOWLEDGE.PM!.sources.filter((s) => s.mayRead(ctx)).map((s) => s.name);
        return { ctx, query: (embeddingRevision, embedding) => moduleVectorQuery(embeddingRevision, embedding, sources, rows) };
    },
};

/** Which search this set is about (the header). */
export function searchMeasuredBy(set: RagEvaluationSet): MeasuredSearch {
    return asksAboutProjects(set) ? projectsSearch : knowledgeSearch();
}
