/**
 * Agent memory's embedding wrapper (agent memory, Step 3): all or nothing, the
 * answer checked rather than trusted, the revision taken from the answer, and
 * no text in a log line.
 */
import { makeRequestContext } from '../helpers/make-context';

const mockFindUnique = jest.fn();
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({ tenantSecuritySettings: { findUnique: mockFindUnique } }),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockMetric = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgentMemoryEmbed: (...args: unknown[]) => mockMetric(...args),
}));

import { embedMemoryPassages, embedMemoryQuery, type MemoryEmbedder } from '@/app-layer/services/agent-memory-embedding';
import { StubEmbeddingProvider, stubVector, type EmbeddingProvider, type EmbeddingResult } from '@/lib/ai/embeddings';
import { INDEX_EMBED_BATCH } from '@/lib/ai/embeddings/types';
import { memoryEmbeddingRevision } from '@/lib/agentic/memory/embedding-revision';

const ctx = makeRequestContext('ADMIN', { agentId: 'agent-1', actorType: 'JOB' });
const DIMS = 64;
const stub = new StubEmbeddingProvider(DIMS);

function provider(
    answer?: (texts: readonly string[], inputType: string) => EmbeddingResult,
    overrides: Partial<Pick<EmbeddingProvider, 'model' | 'dimensions'>> = {},
): EmbeddingProvider & { embed: jest.Mock } {
    return {
        providerId: stub.providerId,
        specifier: stub.specifier,
        model: overrides.model ?? stub.model,
        dimensions: overrides.dimensions ?? DIMS,
        embed: jest.fn(async (texts: readonly string[], opts: { inputType: string }) =>
            answer ? answer(texts, opts.inputType) : stub.embed(texts, { inputType: 'passage' }),
        ),
    };
}

const using = (p: EmbeddingProvider): MemoryEmbedder => () => ({ ok: true, provider: p });

beforeEach(() => {
    jest.clearAllMocks();
    mockFindUnique.mockResolvedValue({ aiResidency: 'EXTERNAL' });
});

describe('a usable answer', () => {
    it('returns one vector per text, in order, with the revision of the reported model', async () => {
        const p = provider();
        const texts = Array.from({ length: 20 }, (_, i) => `fact number ${i}`);
        const res = await embedMemoryPassages(ctx, texts, { embedder: using(p) });
        expect(res).toEqual({
            ok: true,
            vectors: texts.map((t) => stubVector(t, DIMS)),
            revision: `${stub.model}@${DIMS}`,
            dims: DIMS,
        });
        // Batches of the measured size, never one call over the deadline's budget.
        expect(p.embed.mock.calls.map(([batch]) => batch.length)).toEqual([INDEX_EMBED_BATCH, INDEX_EMBED_BATCH, 4]);
        expect(mockMetric).toHaveBeenCalledWith({ inputType: 'passage', outcome: 'ok' });
    });

    it('a passage is embedded as a passage and a query as a query', async () => {
        const p = provider();
        await embedMemoryPassages(ctx, ['a fact'], { embedder: using(p) });
        await embedMemoryQuery(ctx, 'what is the fact', { embedder: using(p) });
        expect(p.embed.mock.calls.map(([, opts]) => opts)).toEqual([{ inputType: 'passage' }, { inputType: 'query' }]);
    });

    it('the tenant’s residency chooses the route', async () => {
        mockFindUnique.mockResolvedValue({ aiResidency: 'LOCAL_ONLY' });
        const embedder = jest.fn(using(provider()));
        await embedMemoryPassages(ctx, ['a fact'], { embedder });
        expect(embedder).toHaveBeenCalledWith({ residency: 'LOCAL_ONLY' });
    });
});

describe('a refusal is the whole call', () => {
    it('a refused route sends nothing', async () => {
        const res = await embedMemoryPassages(ctx, ['a fact'], {
            embedder: () => ({ ok: false, reason: 'LOCAL_EMBED_ROUTE_NOT_CONFIGURED' }),
        });
        expect(res).toEqual({ ok: false, reason: 'ROUTE_REFUSED', route: 'LOCAL_EMBED_ROUTE_NOT_CONFIGURED' });
        expect(mockMetric).toHaveBeenCalledWith({
            inputType: 'passage',
            outcome: 'ROUTE_REFUSED',
            reason: 'LOCAL_EMBED_ROUTE_NOT_CONFIGURED',
        });
    });

    it('a failure in a later batch returns nothing of the earlier ones', async () => {
        let call = 0;
        const p = provider((texts) => (++call === 2 ? { ok: false, reason: 'TIMEOUT' } : stubResult(texts)));
        const res = await embedMemoryPassages(ctx, Array.from({ length: 10 }, (_, i) => `fact ${i}`), { embedder: using(p) });
        expect(res).toEqual({ ok: false, reason: 'EMBED_FAILED', failure: 'TIMEOUT' });
    });

    it.each<[string, (texts: readonly string[]) => EmbeddingResult]>([
        ['another model', (t) => ({ ...stubResult(t), model: 'someone-else' })],
        ['another dimension', (t) => ({ ...stubResult(t), dimensions: 32 })],
        ['too few vectors', (t) => ({ ...stubResult(t), vectors: stubResult(t).vectors.slice(1) })],
        ['a short vector', (t) => ({ ...stubResult(t), vectors: t.map(() => [1, 2, 3]) })],
        ['an all-zero vector', (t) => ({ ...stubResult(t), vectors: t.map(() => new Array(DIMS).fill(0)) })],
        ['a non-finite number', (t) => ({ ...stubResult(t), vectors: t.map(() => [NaN, ...new Array(DIMS - 1).fill(1)]) })],
    ])('%s is UNUSABLE_VECTOR', async (_name, answer) => {
        const res = await embedMemoryPassages(ctx, ['a fact', 'another fact'], { embedder: using(provider(answer)) });
        expect(res).toEqual({ ok: false, reason: 'UNUSABLE_VECTOR' });
    });

    it('a model id that cannot be a revision sends nothing', async () => {
        const p = provider(undefined, { model: 'a model with spaces' });
        expect(await embedMemoryPassages(ctx, ['a fact'], { embedder: using(p) })).toEqual({
            ok: false,
            reason: 'REVISION_UNREPRESENTABLE',
        });
        expect(p.embed).not.toHaveBeenCalled();
    });

    it('no text reaches a log line or a metric', async () => {
        const secret = 'The vendor keeps its SOC 2 report at the portal';
        await embedMemoryPassages(ctx, [secret], { embedder: using(provider(() => ({ ok: false, reason: 'NETWORK_ERROR' }))) });
        expect(mockWarn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify([mockWarn.mock.calls, mockMetric.mock.calls])).not.toContain('SOC 2');
    });
});

describe('the revision', () => {
    it('names the model and the length, never the provider', () => {
        expect(memoryEmbeddingRevision('intfloat/multilingual-e5-small', 384)).toBe('intfloat/multilingual-e5-small@384');
    });

    it.each<[string, number]>([
        ['', 384],
        [' padded', 384],
        ['has space', 384],
        ['ok-model', 0],
        ['ok-model', 1.5],
        ['ok-model', 8193],
        ['m'.repeat(125), 384],
    ])('refuses %j with %d dimensions', (model, dims) => {
        expect(memoryEmbeddingRevision(model, dims)).toBeNull();
    });
});

function stubResult(texts: readonly string[]): EmbeddingResult & { ok: true } {
    return { ok: true, vectors: texts.map((t) => stubVector(t, DIMS)), model: stub.model, dimensions: DIMS };
}
