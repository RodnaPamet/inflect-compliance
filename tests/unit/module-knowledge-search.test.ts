/**
 * The Platform's search by meaning over a module's texts (Islestone module
 * 6.5c), with a store, an embedder and a source of its own: what it asks of each,
 * in which order, and every way it says that it did not search. What a real
 * caller is shown of real rows is `tests/integration/pm-related.test.ts`.
 */
const log: Array<{ message: string; fields: unknown }> = [];
jest.mock('@/lib/observability/logger', () => {
    const line = (message: string, fields: unknown) => void log.push({ message, fields });
    return { logger: { info: line, warn: line, error: line, debug: line } };
});
/** The transactions opened, and whether one is open now. */
const db = { opened: 0, open: false };
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
        db.opened += 1;
        db.open = true;
        try {
            return await fn({});
        } finally {
            db.open = false;
        }
    },
}));
jest.mock('@/app-layer/services/knowledge-index', () => ({ readResidency: async () => 'EU' }));
const source = { name: 'Note', mayRead: jest.fn(), read: jest.fn(), cite: jest.fn() };
const remark = { name: 'Remark', mayRead: jest.fn(), read: jest.fn(), cite: jest.fn() };
jest.mock('@/lib/modules/knowledge-sources', () => ({
    MODULE_KNOWLEDGE: {
        get PM() {
            return { sources: [source, remark] };
        },
    },
}));
const opened = jest.fn();
jest.mock('@/app-layer/usecases/module-knowledge', () => ({ moduleKnowledgeOpen: () => opened() }));

import { VectorStoreError, type VectorMatch } from '@/app-layer/repositories/VectorRepository';
import { MAX_MODULE_QUERY_CHARS, QUERY_DEADLINE_MS, SEARCH_PASSAGES, SEARCH_STATEMENT_MS, searchModuleKnowledge, type ModuleSearchInput } from '@/app-layer/usecases/module-knowledge-search';
import { StubEmbeddingProvider, type EmbeddingResult } from '@/lib/ai/embeddings';
import { chunkParagraphs } from '@/lib/knowledge/paragraph-chunker';

import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('OWNER', { tenantId: 't1', heldModules: ['PM'] });
const SECRET = 'salary of Maria';
const input = (over: Partial<ModuleSearchInput> = {}): ModuleSearchInput => ({ module: 'PM', query: SECRET, scopes: ['p1'], unscoped: true, limit: 10, minSimilarity: 0.5, ...over });

/** The texts as they are now, by id, and how each is cited: a remark as the note it is on. */
let texts: Record<string, string>;
let onNote: Record<string, string>;
const match = (sourceModel: string, sourceId: string, score: number, text = texts[sourceId]!): VectorMatch => ({ sourceModel, sourceId, chunkIndex: 0, contentHash: chunkParagraphs(text)[0]!.contentHash, score });

const provider = new StubEmbeddingProvider(8);
const embed = jest.spyOn(provider, 'embed');
const vectors = { search: jest.fn() };
const deps = () => ({ vectors: vectors as never, embedder: () => ({ ok: true as const, provider }) });
const ask = (over?: Partial<ModuleSearchInput>, d: Parameters<typeof searchModuleKnowledge>[2] = deps()) => searchModuleKnowledge(ctx, input(over), d);
const shown = async (over?: Partial<ModuleSearchInput>) => {
    const found = await ask(over);
    return found.answered ? found.passages.map((p) => [p.id, p.text]) : found.reason;
};

beforeEach(() => {
    jest.clearAllMocks();
    log.length = 0;
    Object.assign(db, { opened: 0, open: false });
    texts = { n1: 'First note', n2: 'Second note', r1: 'A remark on the first' };
    onNote = { r1: 'n1' };
    opened.mockReturnValue(true);
    embed.mockImplementation(async (all) => ({ ok: true, vectors: all.map(() => [1, 0, 0, 0, 0, 0, 0, 0]), model: provider.model, dimensions: 8 }));
    vectors.search.mockResolvedValue([]);
    for (const s of [source, remark]) {
        s.mayRead.mockReturnValue(true);
        s.read.mockImplementation(async (_db, _ctx, ids: string[]) => new Map(ids.filter((id) => id in texts).map((id) => [id, { text: texts[id]!, moduleScopeId: 'p1' }])));
        s.cite.mockImplementation(async (_db, _ctx, ids: string[]) => new Map(ids.filter((id) => id in texts).map((id) => [id, { record: { source: 'Note', id: onNote[id] ?? id }, title: id, label: null, href: `/${id}` }])));
    }
});

it('embeds the query as a query with no transaction open, then asks the store for what the caller may read', async () => {
    embed.mockImplementationOnce(async () => {
        expect(db.open).toBe(false);
        return { ok: true, vectors: [[1, 0, 0, 0, 0, 0, 0, 0]], model: provider.model, dimensions: 8 };
    });
    remark.mayRead.mockReturnValue(false);
    await ask({ scopes: ['p1', 'p2'], unscoped: false });
    expect(embed).toHaveBeenCalledWith([SECRET], { inputType: 'query', signal: expect.any(AbortSignal) });
    expect(vectors.search).toHaveBeenCalledWith(ctx, {
        embeddingRevision: provider.model,
        embedding: [1, 0, 0, 0, 0, 0, 0, 0],
        k: SEARCH_PASSAGES,
        sourceModels: ['Note'],
        moduleRows: { module: 'PM', scopes: ['p1', 'p2'], unscoped: false },
        statementTimeoutMs: SEARCH_STATEMENT_MS,
    });
});

describe('what is shown', () => {
    it('one passage a record, its nearest, up to the limit, and nothing below the floor', async () => {
        vectors.search.mockResolvedValue([match('Remark', 'r1', 0.9), match('Note', 'n1', 0.8), match('Note', 'n2', 0.7)]);
        expect(await shown()).toEqual([['r1', texts.r1], ['n2', texts.n2]]);
        expect(await shown({ limit: 1 })).toEqual([['r1', texts.r1]]);
        expect(await shown({ minSimilarity: 0.75 })).toEqual([['r1', texts.r1]]);
        expect(await shown({ except: { source: 'Note', id: 'n1' } })).toEqual([['n2', texts.n2]]);
        const before = db.opened;
        expect(await shown({ minSimilarity: 0.95 })).toEqual([]);
        expect(db.opened).toBe(before);
    });

    it('nothing that is not cited, and its text is not even read', async () => {
        vectors.search.mockResolvedValue([match('Note', 'n1', 0.9), match('Note', 'n2', 0.8)]);
        source.cite.mockImplementation(async () => new Map([['n2', { record: { source: 'Note', id: 'n2' }, title: 'n2', label: null, href: '/n2' }]]));
        expect(await shown()).toEqual([['n2', texts.n2]]);
        expect(source.read).toHaveBeenCalledWith(expect.anything(), ctx, ['n2']);
    });

    it('the passage only while the record says it, from the record; a further one of the same record that it still says', async () => {
        const long = (tag: string) => `${tag} says something of its own. `.repeat(30).trim();
        const old = `${long('gone')}\n\n${long('kept')}`;
        const [gone, kept] = chunkParagraphs(old);
        vectors.search.mockResolvedValue([
            { sourceModel: 'Note', sourceId: 'n1', chunkIndex: 0, contentHash: gone!.contentHash, score: 0.9 },
            { sourceModel: 'Note', sourceId: 'n1', chunkIndex: 1, contentHash: kept!.contentHash, score: 0.8 },
            { sourceModel: 'Note', sourceId: 'n2', chunkIndex: 0, contentHash: gone!.contentHash, score: 0.7 },
        ]);
        texts.n1 = long('kept');
        expect(await shown()).toEqual([['n1', kept!.text]]);
    });

    it('a match of a source the module does not declare, or may not be read, is passed over', async () => {
        vectors.search.mockResolvedValue([{ ...match('Note', 'n1', 0.9), sourceModel: 'Other' }, match('Remark', 'r1', 0.8)]);
        remark.mayRead.mockReturnValue(false);
        expect(await shown()).toEqual([]);
    });
});

describe('what costs nothing', () => {
    it.each<[string, () => void, Partial<ModuleSearchInput>, unknown]>([
        ['closed by the deployment', () => opened.mockReturnValue(false), {}, 'MODULE_KNOWLEDGE_OFF'],
        ['nothing the caller may read', () => [source, remark].forEach((s) => s.mayRead.mockReturnValue(false)), {}, []],
        ['no scope and nothing outside one', () => {}, { scopes: [], unscoped: false }, []],
        ['a query with no word', () => {}, { query: ' ?! ' }, []],
    ])('%s', async (_what, arrange, over, expected) => {
        arrange();
        expect(await shown(over)).toEqual(expected);
        expect(embed).not.toHaveBeenCalled();
        expect(db.opened).toBe(0);
    });

    it('a request that does not hold the module', async () => {
        const without = makeRequestContext('OWNER', { tenantId: 't1', heldModules: ['CRM'] });
        expect(await searchModuleKnowledge(without, input(), deps())).toEqual({ answered: false, reason: 'MODULE_NOT_HELD' });
        expect(embed).not.toHaveBeenCalled();
    });

    it('a long query is cut, and never inside a character', async () => {
        await ask({ query: `a${'💥'.repeat(MAX_MODULE_QUERY_CHARS)}` });
        const [[text]] = embed.mock.calls[0]!;
        expect(text!.length).toBeLessThanOrEqual(MAX_MODULE_QUERY_CHARS);
        expect(text!.isWellFormed()).toBe(true);
    });
});

describe('when it did not search, it says why, and never the query', () => {
    const answering = (result: EmbeddingResult) => () => void embed.mockResolvedValueOnce(result);
    it.each<[string, () => Parameters<typeof searchModuleKnowledge>[2] | void, string]>([
        ['no store', () => ({ ...deps(), vectors: null }), 'VECTOR_STORE_DISABLED'],
        ['no embedding service', () => ({ ...deps(), embedder: () => ({ ok: false, reason: 'NOT_CONFIGURED' }) as never }), 'EMBEDDING_NOT_CONFIGURED'],
        ['the service refuses', answering({ ok: false, reason: 'HTTP_STATUS', status: 503 }), 'EMBED_FAILED'],
        ['the service answers with another model', answering({ ok: true, vectors: [[1]], model: 'other', dimensions: 1 }), 'EMBED_FAILED'],
        ['the service answers with two vectors', answering({ ok: true, vectors: [[1], [1]], model: provider.model, dimensions: 1 }), 'EMBED_FAILED'],
        ['the store refuses', () => void vectors.search.mockRejectedValueOnce(new VectorStoreError('SEARCH_TIMEOUT', 'too long')), 'STORE_REFUSED'],
    ])('%s', async (_what, arrange, reason) => {
        const d = arrange() ?? deps();
        expect(await ask({}, d)).toEqual({ answered: false, reason });
        expect(log).toHaveLength(1);
        expect(log[0]).toMatchObject({ message: 'module_knowledge.search_unanswered', fields: { module: 'PM', reason } });
        expect(JSON.stringify(log)).not.toContain(SECRET);
    });

    it('the service is slow: given up at the deadline, and told', async () => {
        jest.useFakeTimers();
        try {
            let signal: AbortSignal | undefined;
            embed.mockImplementationOnce((_texts, opts) => ((signal = opts.signal), new Promise(() => {})));
            const asked = ask();
            await jest.advanceTimersByTimeAsync(QUERY_DEADLINE_MS - 1);
            expect(signal!.aborted).toBe(false);
            await jest.advanceTimersByTimeAsync(1);
            expect(await asked).toEqual({ answered: false, reason: 'QUERY_DEADLINE' });
            expect(signal!.aborted).toBe(true);
            expect(vectors.search).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('a fault it has no name for is thrown, and is the caller’s to catch', async () => {
        vectors.search.mockRejectedValueOnce(new Error('connection lost'));
        await expect(ask()).rejects.toThrow('connection lost');
    });
});
