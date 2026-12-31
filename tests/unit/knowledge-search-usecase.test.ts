/**
 * `searchKnowledge` says WHY it cannot answer, and never answers "nothing"
 * when it could not look (vector store Phase 3.1). Every branch here returns
 * before the store or the database is read; the answering path runs against
 * the real tables in `tests/integration/knowledge-search-tool.test.ts`.
 */
jest.mock('@/app-layer/services/knowledge-index', () => ({ readResidency: jest.fn(async () => ({ residency: 'EXTERNAL' })) }));

import { createVectorRepository, type VectorRepository, type VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import { createInProcessVectorStore } from '@/app-layer/repositories/vector/in-process-store';
import type { KnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import { knowledgeRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import { KNOWLEDGE_SOURCE_MODELS } from '@/app-layer/services/knowledge-sources';
import { searchKnowledge } from '@/app-layer/usecases/knowledge-search';
import { StubEmbeddingProvider, STUB_EMBEDDING_MODEL, type EmbedOptions, type EmbeddingResult } from '@/lib/ai/embeddings';
import { makeRequestContext } from '../helpers/make-context';

const DIMS = 64;
const MOUNTED = {
    state: 'MOUNTED',
    revision: knowledgeRetrieverRevision({ model: STUB_EMBEDDING_MODEL, dimensions: DIMS }, null, null),
    record: { file: 'r.json', ranAt: '2026-11-16T00:00:00.000Z' },
    figures: { recallAt10VsExact: 1, recallScored: 1, p95LatencyMs: 1, latencySamples: 1 },
    sources: ['PolicyVersion', 'FileRecord'],
} as const satisfies KnowledgeSearchMount;

class RecordingStub extends StubEmbeddingProvider {
    inputs: EmbedOptions[] = [];
    async embed(texts: readonly string[], opts: EmbedOptions): Promise<EmbeddingResult> {
        this.inputs.push(opts);
        return super.embed(texts, opts);
    }
}

const ctx = makeRequestContext('READER');
const vectors = () => createVectorRepository(createInProcessVectorStore());

/** What the store was asked, per search, by a caller under a mount. */
async function askedFor(caller: typeof ctx, mount: KnowledgeSearchMount): Promise<readonly string[] | undefined> {
    const seen: VectorSearchQuery[] = [];
    const store = { backend: 'pgvector', search: async (_c: unknown, q: VectorSearchQuery) => (seen.push(q), []) } as unknown as VectorRepository;
    const r = await searchKnowledge(caller, { query: 'q' }, { mount, vectors: store, embedder: () => ({ ok: true as const, provider: new RecordingStub(DIMS) }) });
    expect(r.available).toBe(true);
    expect(seen).toHaveLength(1);
    return seen[0].sourceModels;
}

describe('which sources a search reads (vector store Phase 2.5)', () => {
    const everything: KnowledgeSearchMount = { ...MOUNTED, sources: KNOWLEDGE_SOURCE_MODELS };

    it('a source the record did not measure is not searched, whatever the caller may read', async () => {
        expect(await askedFor(makeRequestContext('OWNER'), MOUNTED)).toEqual(['PolicyVersion', 'FileRecord']);
    });

    it('a measured source is searched for a caller its own policy admits, and for nobody else', async () => {
        expect(await askedFor(makeRequestContext('EDITOR'), everything)).toEqual([...KNOWLEDGE_SOURCE_MODELS]);
        const editor = makeRequestContext('EDITOR');
        const noControls = { ...editor, appPermissions: { ...editor.appPermissions, controls: { ...editor.appPermissions.controls, view: false } } };
        // Controls and the saved questionnaire answers share the key their pages take.
        expect(await askedFor(noControls, everything)).toEqual(['PolicyVersion', 'FileRecord', 'KnowledgeNote']);
        // Notes are found by who may search evidence files: the write tier and the download grant.
        const noDownload = { ...editor, appPermissions: { ...editor.appPermissions, evidence: { ...editor.appPermissions.evidence, download: false } } };
        for (const caller of [makeRequestContext('READER'), makeRequestContext('AUDITOR'), noDownload]) {
            expect(await askedFor(caller, everything)).toEqual(['PolicyVersion', 'Control', 'QuestionnaireAnswerLibrary']);
        }
    });

    it('the evaluation’s own mount reads every source, measured or not: measuring is what it is for', async () => {
        const evaluation = { state: 'MOUNTED', revision: MOUNTED.revision, evaluation: { tenantId: ctx.tenantId, setHash: `sha256:${'a'.repeat(64)}` } } as unknown as KnowledgeSearchMount;
        expect(await askedFor(makeRequestContext('EDITOR'), evaluation)).toEqual([...KNOWLEDGE_SOURCE_MODELS]);
    });

    it('a record that measured no source answers NOT_EVALUATED, before anything is embedded', async () => {
        const stub = new RecordingStub(DIMS);
        const r = await searchKnowledge(ctx, { query: 'q' }, { mount: { ...MOUNTED, sources: [] }, vectors: vectors(), embedder: () => ({ ok: true as const, provider: stub }) });
        expect(r).toEqual({ available: false, reason: 'NOT_EVALUATED', detail: 'NO_SOURCE_MEASURED' });
        expect(stub.inputs).toEqual([]);
    });
});

describe('searchKnowledge refuses by name, before reading anything', () => {
    it('a caller who may not read any indexed source is refused by that source’s own policy', async () => {
        const noPolicies = { ...ctx, appPermissions: { ...ctx.appPermissions, policies: { ...ctx.appPermissions.policies, view: false } } };
        await expect(searchKnowledge(noPolicies, { query: 'q' }, { mount: MOUNTED })).rejects.toThrow(/permission to view policies/);
    });

    it('the gate closed, the store off, no route, a different revision: each is named', async () => {
        const stub = new RecordingStub(DIMS);
        const embedder = () => ({ ok: true as const, provider: stub });
        expect(await searchKnowledge(ctx, { query: 'q' }, { mount: { state: 'ABSENT', reason: 'VECTOR_STORE_DISABLED' } })).toEqual({
            available: false,
            reason: 'VECTOR_STORE_DISABLED',
        });
        expect(
            await searchKnowledge(ctx, { query: 'q' }, { mount: { state: 'UNMOUNTED', reason: 'NO_RECORD', detail: '', revision: MOUNTED.revision } }),
        ).toEqual({ available: false, reason: 'NOT_EVALUATED', detail: 'NO_RECORD' });
        expect(await searchKnowledge(ctx, { query: 'q' }, { mount: MOUNTED, vectors: null, embedder })).toEqual({
            available: false,
            reason: 'VECTOR_STORE_DISABLED',
        });
        expect(
            await searchKnowledge(ctx, { query: 'q' }, {
                mount: MOUNTED,
                vectors: vectors(),
                embedder: () => ({ ok: false as const, reason: 'EMBED_ROUTE_NOT_CONFIGURED' as const }),
            }),
        ).toEqual({ available: false, reason: 'EMBEDDING_NOT_CONFIGURED', detail: 'EMBED_ROUTE_NOT_CONFIGURED' });
        const other = new RecordingStub(DIMS * 2);
        expect(
            await searchKnowledge(ctx, { query: 'q' }, { mount: MOUNTED, vectors: vectors(), embedder: () => ({ ok: true as const, provider: other }) }),
        ).toEqual({ available: false, reason: 'REVISION_CHANGED' });
        expect(other.inputs).toEqual([]);
    });

    it('embeds the question as a QUERY, and an empty index is an available answer with no hits', async () => {
        const stub = new RecordingStub(DIMS);
        const result = await searchKnowledge(ctx, { query: '  access reviews  ' }, {
            mount: MOUNTED,
            vectors: vectors(),
            embedder: () => ({ ok: true as const, provider: stub }),
        });
        expect(result).toEqual({ available: true, embeddingModel: STUB_EMBEDDING_MODEL, hits: [], droppedStale: 0 });
        expect(stub.inputs).toEqual([{ inputType: 'query' }]);
    });
});
