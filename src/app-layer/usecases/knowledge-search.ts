/**
 * `searchKnowledge` — the read usecase behind the `search_knowledge` tool
 * (vector store Phase 3.1 and 3.3, `docs/ai-architecture/weaviate.md`).
 *
 *   question ─ embed (input type `query`, the tenant's residency route)
 *            ─ VectorRepository.search: cosine over the revision's partial
 *              HNSW index, this tenant's rows only (RLS + the tenantId filter;
 *              exact below a per-tenant row count, see `pgvector-store.ts`),
 *              restricted to the source models the caller may READ
 *            ─ hydrate under RLS: the chunk's text from `KnowledgeChunk`
 *              (decrypted by the manifest), the citation from the source row
 *            ─ with a reranker (Retriever Phase 2.2-2.3): the store is asked
 *              for the rerank pool (`KNOWLEDGE_RERANK_POOL`, 50), the WHOLE
 *              pool is hydrated as above, and only the passages that survive
 *              hydration are sent to the cross-encoder, which orders them
 *            → hits: { sourceModel, sourceId, chunkIndex, score, text, citation }
 *
 * ── The reranker sees only what the caller may read ────────────────────────
 *
 * Hydration happens BEFORE the rerank and under RLS, through the repositories
 * (G7): a passage reaches the cross-encoder only once its chunk read in this
 * tenant's context, its text still hashes to the vector's, and its source
 * cites, i.e. exactly the passages the caller would be shown. Nothing is ever
 * read from the vector store's side for it. A reranker that is down, refuses,
 * or answers for another model leaves the dense order in place (the
 * provider's WARN and outcome label; `rerank.applied: false` with the reason
 * here), never an empty result.
 *
 * ── Who may read what ───────────────────────────────────────────────────────
 *
 * The tool's authorization is the funnel's (`runReadTool`: exposure, card,
 * scope, `policies.view`); this usecase applies the same read policy the
 * source's own pages apply, PER SOURCE MODEL, and searches only the models it
 * admits (`KNOWLEDGE_SOURCE_READ_POLICY`). A source the caller may not read is
 * never searched rather than searched and filtered, so it cannot crowd the
 * `k` hits the caller may see. With no admitted model the call is refused by
 * the first policy's own error.
 *
 * Of the sources the caller may read, only the ones the mounted record
 * MEASURED are searched (`searchableSources`, vector store Phase 2.5): a source
 * the index has gained since is left out until a committed record vouches for
 * the search with it in.
 *
 * ── What can be wrong, and what it returns ─────────────────────────────────
 *
 * A hit is dropped when its chunk no longer reads under RLS, when the chunk's
 * text no longer hashes to what the vector was computed from (a re-cut the
 * index job has not caught up with), or when its source has no citation (gone
 * or soft-deleted). The store off, the gate closed, the embedding route absent
 * or failing: a named `unavailable` answer, never an empty list that would
 * read as "the corpus says nothing".
 *
 * The text returned is UNTRUSTED: it is tenant-authored policy text. Every
 * engine's call reaches this through `runGuardedTool`, which scans the result
 * with `guardUntrustedInput` and `guardEgress` before the model sees it, and a
 * flagged result latches the run's review (G4).
 *
 * @module app-layer/usecases/knowledge-search
 */
import {
    getVectorRepository,
    VectorStoreError,
    type VectorMatch,
    type VectorRepository,
    type VectorSearchQuery,
} from '@/app-layer/repositories/VectorRepository';
import { KnowledgeChunkRepository } from '@/app-layer/repositories/KnowledgeChunkRepository';
import { assertCanReadControls } from '@/app-layer/policies/control.policies';
import { assertCanReadPolicies } from '@/app-layer/policies/policy.policies';
import { assertCanSearchEvidenceFileText } from '@/app-layer/policies/evidence.policies';
import { readResidency } from '@/app-layer/services/knowledge-index';
import { getKnowledgeSearchMount, searchableSources, type KnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import {
    KNOWLEDGE_RETRIEVAL_K,
    KNOWLEDGE_SEARCH_DEFAULT_K,
    KNOWLEDGE_SEARCH_MAX_K,
    knowledgeRetrievalDepth,
} from '@/app-layer/services/knowledge-search-revision';
import {
    KNOWLEDGE_CITATIONS,
    KNOWLEDGE_SOURCE_MODELS,
    type KnowledgeCitation,
    type KnowledgeSourceModel,
} from '@/app-layer/services/knowledge-sources';
import type { RequestContext } from '@/app-layer/types';
import {
    getEmbeddingProvider,
    getRerankProvider,
    rerankOrKeepHybridOrder,
    type EmbeddingProviderChoice,
    type EmbeddingSelection,
    type RerankOrder,
    type RerankProviderChoice,
} from '@/lib/ai/embeddings';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { chunkContentHash } from '@/lib/knowledge/paragraph-chunker';

export { KNOWLEDGE_SEARCH_DEFAULT_K, KNOWLEDGE_SEARCH_MAX_K };

/** The longest question embedded; `tei-embed` truncates past the model's window. */
export const MAX_KNOWLEDGE_QUERY_CHARS = 1_000;

/**
 * The read policy each source model's own pages apply. A model is searched
 * only for a caller its policy admits. Keyed exhaustively on the source union,
 * so a source added to the index without a policy is a compile error.
 */
export const KNOWLEDGE_SOURCE_READ_POLICY: Readonly<Record<KnowledgeSourceModel, (ctx: RequestContext) => void>> = {
    PolicyVersion: assertCanReadPolicies,
    FileRecord: assertCanSearchEvidenceFileText,
    Control: assertCanReadControls,
    // The questionnaire pages show the library's answers under `controls.view`.
    QuestionnaireAnswerLibrary: assertCanReadControls,
    // A note is text nobody approved: found by who may search evidence files
    // (Owner, Admin and Editor), never by every reader of policies.
    KnowledgeNote: assertCanSearchEvidenceFileText,
};

export interface KnowledgeSearchInput {
    readonly query: string;
    /** 1..`KNOWLEDGE_SEARCH_MAX_K`; absent = `KNOWLEDGE_SEARCH_DEFAULT_K`. */
    readonly k?: number;
}

export interface KnowledgeHit {
    readonly sourceModel: string;
    readonly sourceId: string;
    readonly chunkIndex: number;
    /** Cosine similarity, rounded to four places. */
    readonly score: number;
    /** The chunk's text, decrypted. Tenant-authored: untrusted. */
    readonly text: string;
    readonly citation: KnowledgeCitation;
    /**
     * Where in the source the passage sits (document parsing Phase 2.2): its
     * page, the headings above it (document text: untrusted, like `text`), and
     * whether it is a table rendered as Markdown. Null page and section for a
     * source with neither (policy text).
     */
    readonly location: { readonly page: number | null; readonly sectionPath: string | null; readonly kind: 'text' | 'table' };
}

export type KnowledgeSearchUnavailable =
    | 'VECTOR_STORE_DISABLED'
    | 'EMBEDDING_NOT_CONFIGURED'
    | 'NOT_EVALUATED'
    | 'REVISION_CHANGED'
    | 'EMBED_FAILED'
    | 'STORE_REFUSED';

/**
 * Whether the hits are in the cross-encoder's order. Present only when the
 * revision names a reranker; `applied: false` is the dense order, kept because
 * the reranker could not answer (`reason`).
 */
export type KnowledgeRerankOutcome =
    | { readonly model: string; readonly applied: true }
    | { readonly model: string; readonly applied: false; readonly reason: string };

export type KnowledgeSearchResult =
    | {
          readonly available: true;
          readonly embeddingModel: string;
          readonly hits: readonly KnowledgeHit[];
          /** Hits the index named that did not survive hydration (see the header). */
          readonly droppedStale: number;
          readonly rerank?: KnowledgeRerankOutcome;
      }
    | { readonly available: false; readonly reason: KnowledgeSearchUnavailable; readonly detail?: string };

/** Seams, for tests. The tool passes none. */
export interface KnowledgeSearchDeps {
    readonly vectors?: VectorRepository | null;
    readonly embedder?: (sel: EmbeddingSelection) => EmbeddingProviderChoice;
    readonly reranker?: (sel: EmbeddingSelection) => RerankProviderChoice;
    readonly mount?: KnowledgeSearchMount;
}

/** Of the source models offered, the ones this caller may read, in index order; throws the first refusal when none. */
export function readableSourceModels(
    ctx: RequestContext,
    offered: readonly KnowledgeSourceModel[] = KNOWLEDGE_SOURCE_MODELS,
): KnowledgeSourceModel[] {
    const admitted: KnowledgeSourceModel[] = [];
    let firstRefusal: unknown = null;
    for (const model of offered) {
        try {
            KNOWLEDGE_SOURCE_READ_POLICY[model](ctx);
            admitted.push(model);
        } catch (err) {
            firstRefusal ??= err;
        }
    }
    if (admitted.length === 0) throw firstRefusal;
    return admitted;
}

/**
 * THE store query `searchKnowledge` issues for a caller: the revision's depth
 * (`knowledgeRetrievalDepth`: `KNOWLEDGE_RETRIEVAL_K` without a reranker, the
 * rerank pool with one, whatever `k` the caller asked for) over the source
 * models the caller may read among those `offered` — the mounted record's own
 * for the product, every source for the run that measures them — on the
 * store's default strategy. The
 * Ragas probe builds its ANN arm from this function
 * (`scripts/rag-eval/search-seam.ts`), so the figures a record carries are
 * measured on the product's own call; `tests/unit/rag-eval-gate-agreement.test.ts`
 * fails if the two ever differ in depth or filter.
 */
export function knowledgeVectorQuery(
    ctx: RequestContext,
    embeddingRevision: string,
    embedding: readonly number[],
    rerankModel: string | null,
    offered: readonly KnowledgeSourceModel[],
): VectorSearchQuery & { readonly sourceModels: readonly KnowledgeSourceModel[] } {
    return { embeddingRevision, embedding, k: knowledgeRetrievalDepth(rerankModel), sourceModels: readableSourceModels(ctx, offered) };
}

export async function searchKnowledge(
    ctx: RequestContext,
    input: KnowledgeSearchInput,
    deps: KnowledgeSearchDeps = {},
): Promise<KnowledgeSearchResult> {
    // A caller who may read no source at all is refused before anything else.
    readableSourceModels(ctx);
    const k = Math.min(Math.max(1, Math.trunc(input.k ?? KNOWLEDGE_SEARCH_DEFAULT_K)), KNOWLEDGE_SEARCH_MAX_K);
    const query = input.query.trim().slice(0, MAX_KNOWLEDGE_QUERY_CHARS);

    // ── The gate again, at execution ────────────────────────────────────────
    // The registry withholds the tool while the gate is closed; this keeps "no
    // record, no search" true for any other caller of the usecase too.
    const mount = deps.mount ?? getKnowledgeSearchMount();
    if (mount.state === 'ABSENT') return { available: false, reason: mount.reason };
    if (mount.state === 'UNMOUNTED') return { available: false, reason: 'NOT_EVALUATED', detail: mount.reason };
    // The Ragas answer stage's decision admits its own answer tenant and no
    // other (`services/rag-evaluation-mount.ts`).
    if (mount.evaluation !== undefined && mount.evaluation.tenantId !== ctx.tenantId) {
        return { available: false, reason: 'NOT_EVALUATED', detail: 'EVALUATION_SCOPE_OTHER_TENANT' };
    }

    // What the record measured, and of that what the caller may read.
    const offered = searchableSources(mount);
    if (offered.length === 0) return { available: false, reason: 'NOT_EVALUATED', detail: 'NO_SOURCE_MEASURED' };
    const sourceModels = readableSourceModels(ctx, offered);

    const vectors = deps.vectors === undefined ? getVectorRepository() : deps.vectors;
    if (!vectors) return { available: false, reason: 'VECTOR_STORE_DISABLED' };
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    if (!choice.ok) return { available: false, reason: 'EMBEDDING_NOT_CONFIGURED', detail: choice.reason };
    const provider = choice.provider;
    // The search must run the revision the record measured.
    if (provider.model !== mount.revision.embeddingModel || provider.dimensions !== mount.revision.dimensions) {
        return { available: false, reason: 'REVISION_CHANGED' };
    }

    const embedded = await provider.embed([query], { inputType: 'query' });
    if (!embedded.ok) return { available: false, reason: 'EMBED_FAILED', detail: embedded.reason };
    if (embedded.model !== provider.model || embedded.vectors.length !== 1) {
        return { available: false, reason: 'EMBED_FAILED', detail: 'SERVED_MODEL_MISMATCH' };
    }

    let matches: VectorMatch[];
    const rerankModel = mount.revision.rerankModel;
    try {
        matches = await vectors.search(ctx, knowledgeVectorQuery(ctx, provider.model, embedded.vectors[0], rerankModel, offered));
    } catch (err) {
        if (!(err instanceof VectorStoreError)) throw err;
        return { available: false, reason: 'STORE_REFUSED', detail: err.reason };
    }

    if (rerankModel === null) {
        // Every search retrieves the revision's k and keeps the caller's first k,
        // so the answer is a prefix of what the record evaluated.
        const top = matches.slice(0, k);
        if (top.length === 0) return { available: true, embeddingModel: provider.model, hits: [], droppedStale: 0 };
        const hits = await hydrateUnderRls(ctx, sourceModels, top);
        return { available: true, embeddingModel: provider.model, hits, droppedStale: top.length - hits.length };
    }

    // ── With a reranker: hydrate the WHOLE pool under RLS, then rerank ─────
    // The cross-encoder needs the passages, and it is sent only the ones that
    // survived hydration, in dense order (header).
    const pool = await hydrateUnderRls(ctx, sourceModels, matches);
    const droppedStale = matches.length - pool.length;
    const order = await rerankPool(ctx, deps, rerankModel, query, pool);
    // The cross-encoder ranks the pool down to the revision's k; the caller
    // keeps a prefix of that ranking.
    const hits = order.order.slice(0, k).map((i) => pool[i]);
    const rerank: KnowledgeRerankOutcome = order.reranked
        ? { model: rerankModel, applied: true }
        : { model: rerankModel, applied: false, reason: order.reason };
    return { available: true, embeddingModel: provider.model, hits, droppedStale, rerank };
}

/**
 * The cross-encoder's order over the hydrated pool, or the dense order with the
 * reason. A route that refuses, or one that now serves another model than the
 * revision names, is the dense order too: the revision's record was measured
 * with THIS model, and no other model's order may stand in for it.
 */
async function rerankPool(
    ctx: RequestContext,
    deps: KnowledgeSearchDeps,
    rerankModel: string,
    query: string,
    pool: readonly KnowledgeHit[],
): Promise<{ readonly order: readonly number[]; readonly reranked: true } | { readonly order: readonly number[]; readonly reranked: false; readonly reason: string }> {
    const keepDense = (reason: string) => ({
        reranked: false as const,
        order: pool.slice(0, KNOWLEDGE_RETRIEVAL_K).map((_, i) => i),
        reason,
    });
    if (pool.length === 0) return { reranked: false, order: [], reason: 'EMPTY_INPUT' };
    const choice = (deps.reranker ?? getRerankProvider)(await readResidency(ctx));
    if (!choice.ok) return keepDense(choice.reason);
    if (choice.provider.model !== rerankModel) return keepDense('SERVED_MODEL_MISMATCH');
    const ranked: RerankOrder = await rerankOrKeepHybridOrder(choice.provider, query, pool.map((h) => h.text), {
        topN: KNOWLEDGE_RETRIEVAL_K,
    });
    return ranked;
}

/**
 * The hits that read under RLS, in the order given: the chunk's text from
 * `KnowledgeChunk`, the citation from its source. A hit whose chunk no longer
 * reads, whose text no longer hashes to the vector's, or whose source has no
 * citation is dropped (the header).
 */
async function hydrateUnderRls(
    ctx: RequestContext,
    sourceModels: readonly KnowledgeSourceModel[],
    matches: readonly VectorMatch[],
): Promise<KnowledgeHit[]> {
    return runInTenantContext(ctx, async (db) => {
        const chunks = await KnowledgeChunkRepository.findByKeys(db, ctx, matches);
        const byKey = new Map(chunks.map((c) => [`${c.sourceModel}\u0000${c.sourceId}\u0000${c.chunkIndex}`, c]));
        const citations = new Map<string, KnowledgeCitation>();
        for (const model of sourceModels) {
            const ids = [...new Set(matches.filter((m) => m.sourceModel === model).map((m) => m.sourceId))];
            for (const [id, c] of await KNOWLEDGE_CITATIONS[model](db, ctx, ids)) citations.set(`${model}\u0000${id}`, c);
        }
        const out: KnowledgeHit[] = [];
        for (const m of matches) {
            const chunk = byKey.get(`${m.sourceModel}\u0000${m.sourceId}\u0000${m.chunkIndex}`);
            const citation = citations.get(`${m.sourceModel}\u0000${m.sourceId}`);
            // The vector was computed from this text, or the hit is not cited.
            if (!chunk || !citation || chunk.contentHash !== m.contentHash || chunkContentHash(chunk.text) !== m.contentHash) continue;
            out.push({
                sourceModel: m.sourceModel,
                sourceId: m.sourceId,
                chunkIndex: m.chunkIndex,
                score: Math.round(m.score * 10_000) / 10_000,
                text: chunk.text,
                citation,
                location: { page: chunk.page, sectionPath: chunk.sectionPath, kind: chunk.kind === 'table' ? 'table' : 'text' },
            });
        }
        return out;
    });
}
