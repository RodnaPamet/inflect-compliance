/**
 * Rebuilding one tenant's knowledge vectors from stored chunks: what the
 * rebuild reports when the store or embedding route is off, how it pages and
 * batches the chunks into the store, and how an embedding failure or a store
 * refusal stops it while any other error propagates.
 */
const mockGetVectors = jest.fn();
const mockGetProvider = jest.fn();
const mockFindSettings = jest.fn();

jest.mock('@/lib/db/rls-middleware', () => ({
    ...jest.requireActual('@/lib/db/rls-middleware'),
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({ tenantSecuritySettings: { findUnique: mockFindSettings } }),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/app-layer/repositories/VectorRepository', () => ({
    ...jest.requireActual('@/app-layer/repositories/VectorRepository'),
    getVectorRepository: () => mockGetVectors(),
}));
jest.mock('@/lib/ai/embeddings', () => ({
    ...jest.requireActual('@/lib/ai/embeddings'),
    getEmbeddingProvider: (sel: unknown) => mockGetProvider(sel),
}));

import { KnowledgeChunkRepository } from '@/app-layer/repositories/KnowledgeChunkRepository';
import { VectorStoreError, type VectorRecord, type VectorRepository } from '@/app-layer/repositories/VectorRepository';
import { REINDEX_PAGE_SIZE, reindexTenantKnowledge } from '@/app-layer/services/knowledge-reindex';
import type { EmbeddingProvider, EmbeddingResult } from '@/lib/ai/embeddings';

const TENANT = 'tenant-reindex';
const MODEL = 'intfloat/multilingual-e5-small';

type Chunk = Awaited<ReturnType<typeof KnowledgeChunkRepository.listForTenant>>[number];

function chunks(count: number, from = 0): Chunk[] {
    return Array.from({ length: count }, (_, i) => ({
        id: `chunk-${String(from + i).padStart(4, '0')}`,
        chunkIndex: 0,
        text: `text ${from + i}`,
        contentHash: `hash-${from + i}`,
        chunkerRevision: 'para@1',
        sourceModel: 'Policy',
        sourceId: `policy-${from + i}`,
    }));
}

function provider(embed: (texts: readonly string[]) => EmbeddingResult): EmbeddingProvider {
    return {
        providerId: 'tei',
        specifier: `tei/${MODEL}`,
        model: MODEL,
        dimensions: 2,
        embed: jest.fn(async (texts: readonly string[]) => embed(texts)),
    } as unknown as EmbeddingProvider;
}

const okEmbed = (texts: readonly string[]): EmbeddingResult => ({
    ok: true,
    model: MODEL,
    dimensions: 2,
    vectors: texts.map(() => [0.1, 0.2]),
});

interface FakeStore {
    repo: VectorRepository;
    received: VectorRecord[];
    rebuild: jest.Mock;
}

function store(after?: () => never): FakeStore {
    const received: VectorRecord[] = [];
    const rebuild = jest.fn(async (_ctx: unknown, _rev: string, source: AsyncIterable<readonly VectorRecord[]>) => {
        for await (const batch of source) received.push(...batch);
        if (after) after();
        return { inserted: received.length, updated: 0, unchanged: 0, deleted: 2 };
    });
    return { repo: { rebuildRevision: rebuild } as unknown as VectorRepository, received, rebuild };
}

let listSpy: jest.SpyInstance;

function roster(all: Chunk[]) {
    jest.spyOn(KnowledgeChunkRepository, 'countForTenant').mockResolvedValue(all.length);
    listSpy = jest.spyOn(KnowledgeChunkRepository, 'listForTenant').mockImplementation(async (_db, _ctx, page) => {
        const start = page.afterId ? all.findIndex((c) => c.id === page.afterId) + 1 : 0;
        return all.slice(start, start + page.take);
    });
}

beforeEach(() => {
    mockFindSettings.mockResolvedValue({ aiResidency: 'EXTERNAL' });
});

afterEach(() => {
    jest.restoreAllMocks();
    mockGetVectors.mockReset();
    mockGetProvider.mockReset();
});

const ZERO = { chunks: 0, embedCalls: 0, inserted: 0, updated: 0, unchanged: 0, deleted: 0 };

describe('reindexTenantKnowledge: nothing to rebuild with', () => {
    it("is VECTOR_STORE_DISABLED when the deployment's store is off", async () => {
        mockGetVectors.mockReturnValue(null);
        await expect(reindexTenantKnowledge({ tenantId: TENANT })).resolves.toEqual({ outcome: 'VECTOR_STORE_DISABLED', ...ZERO });
        expect(mockGetProvider).not.toHaveBeenCalled();
    });

    it("asks the deployment's embedding route with the tenant's residency, and stops when it refuses", async () => {
        mockGetVectors.mockReturnValue(store().repo);
        mockGetProvider.mockReturnValue({ ok: false, reason: 'EMBED_ROUTE_NOT_CONFIGURED' });
        await expect(reindexTenantKnowledge({ tenantId: TENANT })).resolves.toEqual({
            outcome: 'EMBEDDING_NOT_CONFIGURED',
            ...ZERO,
            embedFailure: 'EMBED_ROUTE_NOT_CONFIGURED',
        });
        expect(mockGetProvider).toHaveBeenCalledWith({ residency: 'EXTERNAL' });
    });

    it('reads no residency setting as none', async () => {
        mockFindSettings.mockResolvedValue(null);
        const embedder = jest.fn(() => ({ ok: false as const, reason: 'EMBED_MODEL_NOT_CONFIGURED' as const }));
        const r = await reindexTenantKnowledge({ tenantId: TENANT }, { vectors: store().repo, embedder });
        expect(r.outcome).toBe('EMBEDDING_NOT_CONFIGURED');
        expect(embedder).toHaveBeenCalledWith({ residency: null });
    });
});

describe('reindexTenantKnowledge: the rebuild', () => {
    it('pages through every chunk, embeds them in batches and hands the store one vector per chunk', async () => {
        const all = chunks(REINDEX_PAGE_SIZE + 3);
        roster(all);
        const s = store();
        const p = provider(okEmbed);
        mockGetProvider.mockReturnValue({ ok: true, provider: p });
        const r = await reindexTenantKnowledge({ tenantId: TENANT }, { vectors: s.repo });
        expect(r).toEqual({
            outcome: 'REBUILT',
            embeddingModel: MODEL,
            chunks: 203,
            embedCalls: 26,
            inserted: 203,
            updated: 0,
            unchanged: 0,
            deleted: 2,
        });
        expect(listSpy.mock.calls.map((c) => c[2])).toEqual([
            { afterId: undefined, take: REINDEX_PAGE_SIZE },
            { afterId: all[REINDEX_PAGE_SIZE - 1].id, take: REINDEX_PAGE_SIZE },
        ]);
        expect(s.rebuild.mock.calls[0][1]).toBe(MODEL);
        expect(s.rebuild.mock.calls[0][3]).toEqual({ allowEmpty: false });
        expect(s.received[202]).toEqual({
            sourceModel: 'Policy',
            sourceId: 'policy-202',
            chunkIndex: 0,
            embeddingRevision: MODEL,
            contentHash: 'hash-202',
            embedding: [0.1, 0.2],
        });
        expect(p.embed).toHaveBeenCalledWith(['text 0', 'text 1', 'text 2', 'text 3', 'text 4', 'text 5', 'text 6', 'text 7'], {
            inputType: 'passage',
        });
    });

    it('allows an empty rebuild only when the tenant holds no chunk', async () => {
        roster([]);
        const s = store();
        const r = await reindexTenantKnowledge({ tenantId: TENANT }, { vectors: s.repo, embedder: () => ({ ok: true, provider: provider(okEmbed) }) });
        expect(r).toEqual({ outcome: 'REBUILT', embeddingModel: MODEL, chunks: 0, embedCalls: 0, inserted: 0, updated: 0, unchanged: 0, deleted: 2 });
        expect(s.rebuild.mock.calls[0][3]).toEqual({ allowEmpty: true });
    });
});

describe('reindexTenantKnowledge: stops', () => {
    async function runWith(embed: (texts: readonly string[]) => EmbeddingResult) {
        roster(chunks(12));
        return reindexTenantKnowledge({ tenantId: TENANT }, { vectors: store().repo, embedder: () => ({ ok: true, provider: provider(embed) }) });
    }

    it('is EMBED_FAILED with the provider reason when an embedding call fails', async () => {
        let call = 0;
        const r = await runWith((texts) => {
            call += 1;
            return call === 1 ? okEmbed(texts) : { ok: false, reason: 'TIMEOUT' };
        });
        expect(r).toEqual({ outcome: 'EMBED_FAILED', ...ZERO, embeddingModel: MODEL, chunks: 8, embedCalls: 2, embedFailure: 'TIMEOUT' });
    });

    it('is EMBED_FAILED when another model answered', async () => {
        const r = await runWith((texts) => ({ ok: true, model: 'BAAI/bge-m3', dimensions: 2, vectors: texts.map(() => [1, 0]) }));
        expect(r.outcome).toBe('EMBED_FAILED');
        expect(r.embedFailure).toBe('SERVED_MODEL_MISMATCH');
    });

    it('is EMBED_FAILED when the vector count is not the batch size', async () => {
        const r = await runWith(() => ({ ok: true, model: MODEL, dimensions: 2, vectors: [[1, 0]] }));
        expect(r.embedFailure).toBe('COUNT_MISMATCH');
        expect(r.chunks).toBe(0);
    });

    it('is STORE_REFUSED with the refusal when the store refuses the rebuild', async () => {
        roster(chunks(3));
        const s = store(() => {
            throw new VectorStoreError('PGVECTOR_NOT_INSTALLED', 'no extension');
        });
        const r = await reindexTenantKnowledge({ tenantId: TENANT }, { vectors: s.repo, embedder: () => ({ ok: true, provider: provider(okEmbed) }) });
        expect(r).toEqual({ outcome: 'STORE_REFUSED', ...ZERO, embeddingModel: MODEL, chunks: 3, embedCalls: 1, storeRefusal: 'PGVECTOR_NOT_INSTALLED' });
    });

    it('lets any other error propagate', async () => {
        roster(chunks(3));
        const s = store(() => {
            throw new Error('disk on fire');
        });
        await expect(
            reindexTenantKnowledge({ tenantId: TENANT }, { vectors: s.repo, embedder: () => ({ ok: true, provider: provider(okEmbed) }) }),
        ).rejects.toThrow('disk on fire');
    });
});
