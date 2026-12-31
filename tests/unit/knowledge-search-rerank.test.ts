/**
 * `searchKnowledge` with a reranker (Retriever Phase 2.2-2.3,
 * `docs/ai-architecture/nemotron-retriever.md`):
 *
 *   • the store is asked for the rerank pool (30), not the revision's k;
 *   • the WHOLE pool is hydrated first, and the cross-encoder is sent only the
 *     passages that survived hydration, in dense order;
 *   • the cross-encoder's order decides the hits, a prefix of the revision's k;
 *   • a reranker that is down, refuses, or serves another model leaves the
 *     dense order in place and says why — never an empty result.
 *
 * The database is a seam here (the RLS half runs against the real tables in
 * `tests/integration/knowledge-search-tool.test.ts`): a chunk the "tenant"
 * cannot read is simply one the repository does not return.
 */
jest.mock('@/app-layer/services/knowledge-index', () => ({ readResidency: jest.fn(async () => ({ residency: 'EXTERNAL' })) }));
jest.mock('@/lib/db/rls-middleware', () => ({ runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn({})) }));

interface FakeChunk {
    sourceModel: string;
    sourceId: string;
    chunkIndex: number;
    text: string;
}
const mockReadable: FakeChunk[] = [];
jest.mock('@/app-layer/repositories/KnowledgeChunkRepository', () => ({
    KnowledgeChunkRepository: {
        findByKeys: jest.fn(async (_db: unknown, _ctx: unknown, keys: Array<{ sourceModel: string; sourceId: string; chunkIndex: number }>) => {
            const { chunkContentHash } = jest.requireActual('@/lib/knowledge/paragraph-chunker');
            return mockReadable
                .filter((c) => keys.some((k) => k.sourceModel === c.sourceModel && k.sourceId === c.sourceId && k.chunkIndex === c.chunkIndex))
                .map((c) => ({ ...c, contentHash: chunkContentHash(c.text), kind: 'text', page: null, sectionPath: null }));
        }),
    },
}));
jest.mock('@/app-layer/services/knowledge-sources', () => {
    const actual = jest.requireActual('@/app-layer/services/knowledge-sources');
    const cite = async (_db: unknown, _ctx: unknown, ids: string[]) =>
        new Map(ids.map((id) => [id, { kind: 'policy', id: `policy-${id}`, title: id, version: 1 }]));
    return { ...actual, KNOWLEDGE_CITATIONS: { PolicyVersion: cite, FileRecord: cite } };
});

import type { VectorMatch, VectorRepository, VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import type { KnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import {
    KNOWLEDGE_RERANK_POOL,
    KNOWLEDGE_RETRIEVAL_K,
    knowledgeRetrievalDepth,
    knowledgeRetrieverRevision,
} from '@/app-layer/services/knowledge-search-revision';
import { searchKnowledge } from '@/app-layer/usecases/knowledge-search';
import {
    MAX_RERANK_PASSAGES,
    retrieverRevisionKey,
    StubEmbeddingProvider,
    StubRerankProvider,
    STUB_EMBEDDING_MODEL,
    STUB_RERANK_MODEL,
    type RerankOptions,
    type RerankProviderChoice,
    type RerankResult,
} from '@/lib/ai/embeddings';
import { chunkContentHash } from '@/lib/knowledge/paragraph-chunker';
import { makeRequestContext } from '../helpers/make-context';

const DIMS = 64;
const ctx = makeRequestContext('READER');

function mountFor(rerankModel: string | null): KnowledgeSearchMount {
    return {
        state: 'MOUNTED',
        revision: knowledgeRetrieverRevision({ model: STUB_EMBEDDING_MODEL, dimensions: DIMS }, null, rerankModel),
        record: { file: 'r.json', ranAt: '2026-12-11T00:00:00.000Z' },
        figures: { recallAt10VsExact: 1, recallScored: 1, p95LatencyMs: 1, latencySamples: 1 },
        sources: ['PolicyVersion', 'FileRecord'],
    };
}

/** `n` policy chunks, in dense order: the store's best match first. Text `passage <i>` plus `extra` words. */
function corpus(n: number, extra: (i: number) => string = () => ''): FakeChunk[] {
    return Array.from({ length: n }, (_, i) => ({ sourceModel: 'PolicyVersion', sourceId: `pv${i}`, chunkIndex: 0, text: `passage ${i} ${extra(i)}`.trim() }));
}

/** A store that answers with `chunks` in the given order, recording what it was asked. */
function storeOf(chunks: readonly FakeChunk[]): { vectors: VectorRepository; asked: VectorSearchQuery[] } {
    const asked: VectorSearchQuery[] = [];
    const vectors = {
        backend: 'pgvector',
        search: async (_c: unknown, q: VectorSearchQuery): Promise<VectorMatch[]> => {
            asked.push(q);
            return chunks.slice(0, q.k).map((c, i) => ({ ...c, contentHash: chunkContentHash(c.text), score: 1 - i / 100 }));
        },
    } as unknown as VectorRepository;
    return { vectors, asked };
}

class RecordingReranker extends StubRerankProvider {
    seen: string[][] = [];
    async rerank(query: string, passages: readonly string[], opts: RerankOptions): Promise<RerankResult> {
        this.seen.push([...passages]);
        return super.rerank(query, passages, opts);
    }
}

const embedder = () => ({ ok: true as const, provider: new StubEmbeddingProvider(DIMS) });

beforeEach(() => {
    mockReadable.length = 0;
});

describe('the revision says whether a search reranks', () => {
    it('configuring a reranker is a new revision, and the store is asked for the pool', () => {
        const plain = knowledgeRetrieverRevision({ model: STUB_EMBEDDING_MODEL, dimensions: DIMS }, null, null);
        const reranked = knowledgeRetrieverRevision({ model: STUB_EMBEDDING_MODEL, dimensions: DIMS }, null, STUB_RERANK_MODEL);
        expect(retrieverRevisionKey(plain)).not.toBe(retrieverRevisionKey(reranked));
        expect(reranked.rerankModel).toBe(STUB_RERANK_MODEL);
        // The record's k is unchanged: the reranker ranks the pool down to it.
        expect(reranked.k).toBe(plain.k);
        expect(knowledgeRetrievalDepth(null)).toBe(KNOWLEDGE_RETRIEVAL_K);
        expect(knowledgeRetrievalDepth(STUB_RERANK_MODEL)).toBe(KNOWLEDGE_RERANK_POOL);
        // Wide enough for the record's k, and never more than a reranker is sent.
        expect(KNOWLEDGE_RERANK_POOL).toBeGreaterThanOrEqual(KNOWLEDGE_RETRIEVAL_K);
        expect(KNOWLEDGE_RERANK_POOL).toBeLessThanOrEqual(MAX_RERANK_PASSAGES);
        expect(KNOWLEDGE_RERANK_POOL).toBe(30);
    });
});

describe('searchKnowledge with a reranker', () => {
    it('asks the store for the pool, sends the hydrated pool in dense order, and returns the cross-encoder’s order', async () => {
        // Only the last passage names what the question asks: dense order puts
        // it last, the cross-encoder first.
        const chunks = corpus(30, (i) => (i === 29 ? 'signing key rotation' : ''));
        mockReadable.push(...chunks);
        const { vectors, asked } = storeOf(chunks);
        const reranker = new RecordingReranker();
        const r = await searchKnowledge(ctx, { query: 'signing key rotation', k: 3 }, {
            mount: mountFor(STUB_RERANK_MODEL),
            vectors,
            embedder,
            reranker: () => ({ ok: true, provider: reranker }),
        });
        expect(asked.map((q) => q.k)).toEqual([KNOWLEDGE_RERANK_POOL]);
        expect(reranker.seen).toEqual([chunks.map((c) => c.text)]);
        if (!r.available) throw new Error(r.reason);
        expect(r.rerank).toEqual({ model: STUB_RERANK_MODEL, applied: true });
        expect(r.hits).toHaveLength(3);
        expect(r.hits[0].sourceId).toBe('pv29');
        expect(r.droppedStale).toBe(0);
    });

    it('never sends the reranker a passage that did not survive hydration', async () => {
        const chunks = corpus(6);
        // pv1 and pv4 do not read in this context (RLS) — the store named them anyway.
        mockReadable.push(...chunks.filter((c) => c.sourceId !== 'pv1' && c.sourceId !== 'pv4'));
        // pv2's text moved since its vector was computed.
        mockReadable.splice(mockReadable.findIndex((c) => c.sourceId === 'pv2'), 1, { ...chunks[2], text: 'rewritten since' });
        const { vectors } = storeOf(chunks);
        const reranker = new RecordingReranker();
        const r = await searchKnowledge(ctx, { query: 'passage', k: 10 }, {
            mount: mountFor(STUB_RERANK_MODEL),
            vectors,
            embedder,
            reranker: () => ({ ok: true, provider: reranker }),
        });
        expect(reranker.seen).toEqual([['passage 0', 'passage 3', 'passage 5']]);
        if (!r.available) throw new Error(r.reason);
        expect(r.droppedStale).toBe(3);
        expect(r.hits.map((h) => h.sourceId).sort()).toEqual(['pv0', 'pv3', 'pv5']);
    });

    it.each<[string, RerankProviderChoice | (() => RerankProviderChoice), string]>([
        ['an outage', { ok: true, provider: { ...new StubRerankProvider(), model: STUB_RERANK_MODEL, rerank: async () => ({ ok: false, reason: 'UNREACHABLE' }) } as unknown as StubRerankProvider }, 'UNREACHABLE'],
        ['an unconfigured route', { ok: false, reason: 'RERANK_ROUTE_NOT_CONFIGURED' }, 'RERANK_ROUTE_NOT_CONFIGURED'],
        ['a route serving another model', { ok: true, provider: Object.assign(new StubRerankProvider(), { model: 'another/reranker' }) as unknown as StubRerankProvider }, 'SERVED_MODEL_MISMATCH'],
    ])('%s keeps the dense order, says why, and still answers', async (_name, choice, reason) => {
        const chunks = corpus(25);
        mockReadable.push(...chunks);
        const { vectors } = storeOf(chunks);
        const r = await searchKnowledge(ctx, { query: 'passage', k: 5 }, {
            mount: mountFor(STUB_RERANK_MODEL),
            vectors,
            embedder,
            reranker: () => (typeof choice === 'function' ? choice() : choice),
        });
        if (!r.available) throw new Error(r.reason);
        expect(r.rerank).toEqual({ model: STUB_RERANK_MODEL, applied: false, reason });
        expect(r.hits.map((h) => h.sourceId)).toEqual(['pv0', 'pv1', 'pv2', 'pv3', 'pv4']);
    });

    it('an empty pool is an available answer with no hits, and no reranker call', async () => {
        const { vectors } = storeOf([]);
        const reranker = new RecordingReranker();
        const r = await searchKnowledge(ctx, { query: 'q' }, {
            mount: mountFor(STUB_RERANK_MODEL),
            vectors,
            embedder,
            reranker: () => ({ ok: true, provider: reranker }),
        });
        expect(reranker.seen).toEqual([]);
        if (!r.available) throw new Error(r.reason);
        expect(r.hits).toEqual([]);
    });
});

describe('searchKnowledge without a reranker is unchanged', () => {
    it('asks the store for the revision’s k, calls no reranker, and carries no rerank outcome', async () => {
        const chunks = corpus(30);
        mockReadable.push(...chunks);
        const { vectors, asked } = storeOf(chunks);
        const reranker = new RecordingReranker();
        const r = await searchKnowledge(ctx, { query: 'passage', k: 4 }, {
            mount: mountFor(null),
            vectors,
            embedder,
            reranker: () => ({ ok: true, provider: reranker }),
        });
        expect(asked.map((q) => q.k)).toEqual([KNOWLEDGE_RETRIEVAL_K]);
        expect(reranker.seen).toEqual([]);
        if (!r.available) throw new Error(r.reason);
        expect(r).not.toHaveProperty('rerank');
        expect(r.hits.map((h) => h.sourceId)).toEqual(['pv0', 'pv1', 'pv2', 'pv3']);
    });
});
