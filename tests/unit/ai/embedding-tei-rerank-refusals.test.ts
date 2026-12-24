/**
 * The TEI reranker's refusals before and after it sends passages: nothing to
 * rerank and an over-size request send nothing; an /info that is not TEI's
 * shape stops before any passage leaves; a failed /rerank, a malformed answer,
 * and a hit naming a passage that was never sent or naming one twice each
 * refuse the whole answer.
 */
const mockFetch = jest.fn<Promise<Response>, [string, (RequestInit & { dispatcher?: unknown }) | undefined]>();
jest.mock('undici', () => ({
    Agent: class {},
    fetch: (url: string, init?: RequestInit) => mockFetch(url, init),
}));

const mockLookup = jest.fn<Promise<{ address: string; family: number }[]>, [string, unknown]>();
jest.mock('node:dns', () => ({
    promises: { lookup: (host: string, opts: unknown) => mockLookup(host, opts) },
}));

const mockRecord = jest.fn();
jest.mock('@/lib/ai/embeddings/metrics', () => {
    const actual = jest.requireActual('@/lib/ai/embeddings/metrics');
    return { ...actual, recordEmbeddingRequest: (x: unknown) => mockRecord(x) };
});

jest.mock('@/lib/observability', () => ({ logger: { warn: jest.fn() } }));

import { TEI_MAX_REQUEST_BYTES, TeiRerankProvider } from '@/lib/ai/embeddings/tei-provider';

const BASE = 'http://tei-rerank:8080/';

function reranker(): TeiRerankProvider {
    return new TeiRerankProvider({ specifier: 'inflect-local/rerank-m', baseUrl: BASE });
}

function json(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
}

/** A TEI whose /info answers `info` and whose /rerank answers `rerank`. */
function tei(info: () => Response, rerank: () => Response): void {
    mockFetch.mockImplementation(async (url) => (url.endsWith('/info') ? info() : rerank()));
}

const SERVED = () => json({ model_id: 'rerank-m' });

beforeEach(() => {
    mockFetch.mockReset();
    mockLookup.mockReset().mockResolvedValue([{ address: '172.18.0.9', family: 4 }]);
    mockRecord.mockReset();
});

describe('TeiRerankProvider refusals that send nothing', () => {
    it('refuses an empty passage list', async () => {
        await expect(reranker().rerank('q', [], { topN: 3 })).resolves.toEqual({ ok: false, reason: 'EMPTY_INPUT' });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('refuses a request body over the byte cap', async () => {
        const huge = 'x'.repeat(TEI_MAX_REQUEST_BYTES);
        await expect(reranker().rerank('q', [huge], { topN: 1 })).resolves.toEqual({ ok: false, reason: 'INPUT_TOO_LARGE' });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('stops at an /info answer that is not TEI\'s shape, before any passage is sent', async () => {
        tei(() => json({ model_id: 42 }), SERVED);
        await expect(reranker().rerank('q', ['confidential'], { topN: 1 })).resolves.toEqual({
            ok: false,
            reason: 'MALFORMED_RESPONSE',
        });
        expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(['http://tei-rerank:8080/info']);
    });
});

describe('TeiRerankProvider refusals of the /rerank answer', () => {
    it('reports a /rerank that answered with an error status', async () => {
        tei(SERVED, () => new Response('overloaded', { status: 503 }));
        await expect(reranker().rerank('q', ['a'], { topN: 1 })).resolves.toEqual({
            ok: false,
            reason: 'HTTP_STATUS',
            status: 503,
        });
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('refuses a /rerank answer that is not a list of scored indexes', async () => {
        tei(SERVED, () => json({ results: [{ index: 0, score: 0.9 }] }));
        await expect(reranker().rerank('q', ['a'], { topN: 1 })).resolves.toEqual({
            ok: false,
            reason: 'MALFORMED_RESPONSE',
        });
    });

    it('refuses a hit naming a passage that was never sent', async () => {
        tei(SERVED, () => json([{ index: 0, score: 0.4 }, { index: 2, score: 0.9 }]));
        await expect(reranker().rerank('q', ['a', 'b'], { topN: 2 })).resolves.toEqual({
            ok: false,
            reason: 'COUNT_MISMATCH',
        });
    });

    it('refuses a passage scored twice', async () => {
        tei(SERVED, () => json([{ index: 1, score: 0.4 }, { index: 1, score: 0.9 }]));
        await expect(reranker().rerank('q', ['a', 'b'], { topN: 2 })).resolves.toEqual({
            ok: false,
            reason: 'COUNT_MISMATCH',
        });
    });
});
