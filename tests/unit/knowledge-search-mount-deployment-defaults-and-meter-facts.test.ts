/**
 * The `search_knowledge` mount gate read from the deployment's own defaults
 * (embedding route, parser and reranker, the working directory), and the
 * refusals that come from missing directories, an unreadable set, cost-meter
 * facts that name no Ragas share, and probes that carry no exact top-10.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

const mockRoute = jest.fn();
const mockParser = jest.fn();
const mockRerank = jest.fn();

jest.mock('@/lib/ai/embeddings', () => ({
    ...jest.requireActual('@/lib/ai/embeddings'),
    resolveEmbeddingRoute: () => mockRoute(),
    deploymentRerankModel: () => mockRerank(),
}));
jest.mock('@/lib/ai/parsing', () => ({
    ...jest.requireActual('@/lib/ai/parsing'),
    deploymentParserRevision: () => mockParser(),
}));

import { resolveKnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import { knowledgeRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import { ragSetHash, RagEvaluationSetSchema, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';

const REPO = path.resolve(__dirname, '../..');
const ROUTE = { model: 'intfloat/multilingual-e5-small', dimensions: 384 };
const SET_RAW = JSON.parse(fs.readFileSync(path.join(REPO, 'evals/rag/sets/seed-policies.json'), 'utf-8')) as unknown;
const SET: RagEvaluationSet = RagEvaluationSetSchema.parse(SET_RAW);
const PRICES = fs.readFileSync(path.join(REPO, 'evals/cost-meter/prices.json'));
const PRICE_HASH = `sha256:${createHash('sha256').update(PRICES).digest('hex')}`;

const chunk = (i: number) => ({ sourceModel: 'Policy', sourceKey: 'access-management-policy', chunkIndex: i });
const TOP = Array.from({ length: 10 }, (_, i) => chunk(i));

function record(opts: { revision?: unknown; ranAt?: string; exact?: ReturnType<typeof chunk>[] } = {}) {
    return {
        setHash: ragSetHash(SET),
        corpus: 'seed',
        retrieverRevision: opts.revision ?? knowledgeRetrieverRevision(ROUTE, null, null),
        judgeRevision: {
            provider: 'anthropic',
            model: 'claude-haiku-4-5',
            embeddingModel: 'judge-embed',
            ragasVersion: '0.2.0',
            priceTableHash: PRICE_HASH,
        },
        answerRevision: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
        ranAt: opts.ranAt ?? '2026-11-16T01:00:00.000Z',
        status: 'COMPLETE',
        spendUsd: 0.4,
        cases: SET.cases.map((c) => ({
            caseId: c.id,
            answer: c.kind === 'missing-input' ? `The documents do not include ${c.missingDocument ?? ''}.` : 'an answer',
            retrieved: [],
            retrievalProbe: { ann: TOP, exact: opts.exact ?? TOP, latencyMs: 40 },
            metrics: { faithfulness: 1, answerRelevancy: 1, contextPrecision: 1, contextRecall: 1 },
            abstained: c.kind === 'refusal' || c.kind === 'missing-input',
            judgeOutputs: [],
        })),
    };
}

interface TreeOptions {
    records?: Record<string, unknown>;
    sets?: Record<string, string> | null;
    prices?: string;
    shares?: string;
}

let root: string | undefined;
function tree(o: TreeOptions = {}): string {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-mount-defaults-'));
    const at = root;
    fs.mkdirSync(path.join(at, 'evals/rag/records'), { recursive: true });
    fs.mkdirSync(path.join(at, 'evals/rag/sets'), { recursive: true });
    fs.mkdirSync(path.join(at, 'evals/cost-meter'), { recursive: true });
    const sets = o.sets === undefined ? { 'seed-policies.json': JSON.stringify(SET_RAW) } : (o.sets ?? {});
    for (const [file, body] of Object.entries(sets)) fs.writeFileSync(path.join(at, 'evals/rag/sets', file), body);
    fs.writeFileSync(path.join(at, 'evals/cost-meter/prices.json'), o.prices ?? PRICES);
    fs.writeFileSync(
        path.join(at, 'evals/cost-meter/shares.json'),
        o.shares ?? fs.readFileSync(path.join(REPO, 'evals/cost-meter/shares.json')),
    );
    for (const [file, body] of Object.entries(o.records ?? {})) {
        fs.writeFileSync(path.join(at, 'evals/rag/records', file), JSON.stringify(body));
    }
    return at;
}

beforeEach(() => {
    mockRoute.mockReturnValue({ ok: true, specifier: 'tei/intfloat/multilingual-e5-small', dimensions: 384 });
    mockParser.mockReturnValue(null);
    mockRerank.mockReturnValue(null);
});

afterEach(() => {
    jest.restoreAllMocks();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
});

const explicit = (o: TreeOptions) => resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree(o) });
const reasonOf = (m: ReturnType<typeof resolveKnowledgeSearchMount>) => (m.state === 'UNMOUNTED' ? m.reason : m.state);
const detailOf = (m: ReturnType<typeof resolveKnowledgeSearchMount>) => (m.state === 'UNMOUNTED' ? m.detail : '');

describe('the deployment decides the route, parser and reranker when no override is passed', () => {
    it('keys on the configured embedding route and mounts its passing record', () => {
        const m = resolveKnowledgeSearchMount({ storeEnabled: true, root: tree({ records: { 'r.json': record() } }) });
        expect(m.state).toBe('MOUNTED');
        expect(m.state === 'MOUNTED' && m.revision).toEqual(knowledgeRetrieverRevision(ROUTE, null, null));
    });

    it('is absent when the embedding route refuses', () => {
        mockRoute.mockReturnValue({ ok: false, reason: 'EMBED_ROUTE_NOT_CONFIGURED' });
        expect(resolveKnowledgeSearchMount({ storeEnabled: true, root: '/nonexistent' })).toEqual({
            state: 'ABSENT',
            reason: 'EMBEDDING_NOT_CONFIGURED',
        });
    });

    it("refuses a record measured without the deployment's parser or reranker", () => {
        mockParser.mockReturnValue('docling-serve@1.38.2+stitch@1');
        const parsed = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree({ records: { 'r.json': record() } }) });
        expect(reasonOf(parsed)).toBe('NO_RECORD');
        expect(parsed.state === 'UNMOUNTED' && parsed.revision).toEqual(knowledgeRetrieverRevision(ROUTE, 'docling-serve@1.38.2+stitch@1', null));

        mockParser.mockReturnValue(null);
        mockRerank.mockReturnValue('BAAI/bge-reranker-v2-m3');
        const reranked = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree({ records: { 'r.json': record() } }) });
        expect(reasonOf(reranked)).toBe('NO_RECORD');
    });

    it('an explicit null parser or reranker means none, whatever the deployment says', () => {
        mockParser.mockReturnValue('docling-serve@1.38.2+stitch@1');
        mockRerank.mockReturnValue('BAAI/bge-reranker-v2-m3');
        const m = resolveKnowledgeSearchMount({
            storeEnabled: true,
            route: ROUTE,
            root: tree({ records: { 'r.json': record() } }),
            parserRevision: null,
            rerankModel: null,
        });
        expect(m.state).toBe('MOUNTED');
    });

    it('reads evals/ under the working directory when no root is given', () => {
        const at = tree({ records: { 'r.json': record() } });
        jest.spyOn(process, 'cwd').mockReturnValue(at);
        const m = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE });
        expect(m.state === 'MOUNTED' && m.record).toEqual({ file: 'r.json', ranAt: '2026-11-16T01:00:00.000Z' });
    });
});

describe('what the gate reads from evals/', () => {
    it('a missing records directory is no record, naming no other revision', () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-mount-empty-'));
        const m = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root });
        expect(reasonOf(m)).toBe('NO_RECORD');
        expect(detailOf(m)).toBe(
            `no record under ${path.join('evals', 'rag', 'records')} is for this retriever revision (intfloat/multilingual-e5-small, 384 dimensions)`,
        );
    });

    it('two passing records that ran at the same instant are ordered by file name', () => {
        const m = explicit({ records: { 'b.json': record(), 'a.json': record() } });
        expect(m.state === 'MOUNTED' ? m.record?.file : undefined).toBe('b.json');
    });

    it('an unreadable set file is NO_SET, not a skipped file', () => {
        const m = explicit({ records: { 'r.json': record() }, sets: { 'broken.json': '{ not json' } });
        expect(reasonOf(m)).toBe('NO_SET');
    });

    it('a shares file naming no Ragas share leaves the cost meter unreadable', () => {
        const noRagas = explicit({ records: { 'r.json': record() }, shares: JSON.stringify({ shares: { garak: { usd: 5 } } }) });
        expect(reasonOf(noRagas)).toBe('COST_METER_UNREADABLE');
        expect(detailOf(noRagas)).toBe('shares.json names no ragas share');
        const noShares = explicit({ records: { 'r.json': record() }, shares: JSON.stringify({ nightlyCapUsd: 15 }) });
        expect(detailOf(noShares)).toBe('shares.json names no ragas share');
        const notANumber = explicit({ records: { 'r.json': record() }, shares: JSON.stringify({ shares: { ragas: { usd: '10' } } }) });
        expect(detailOf(notANumber)).toBe('shares.json names no ragas share');
    });

    it('an unparseable price table leaves the cost meter unreadable', () => {
        expect(reasonOf(explicit({ records: { 'r.json': record() }, prices: '{ nope' }))).toBe('COST_METER_UNREADABLE');
    });

    it('a price table listing no models is still hashed and handed to the record check', () => {
        const m = explicit({ records: { 'r.json': record() }, prices: JSON.stringify({ note: 'empty' }) });
        expect(reasonOf(m)).toBe('PRICE_TABLE_MISMATCH');
    });

    it('no probe carrying an exact top-10 is RECALL_NOT_MEASURED, never a pass', () => {
        const m = explicit({ records: { 'r.json': record({ exact: [] }) } });
        expect(reasonOf(m)).toBe('RECALL_NOT_MEASURED');
        expect(detailOf(m)).toBe('r.json: no probe carried an exact top-10');
    });
});
