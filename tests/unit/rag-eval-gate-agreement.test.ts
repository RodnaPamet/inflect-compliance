/**
 * The Ragas nightly and the `search_knowledge` mount gate agree
 * (Ragas Phase 1.2; vector store Phase 3.5-3.6; owner decisions 2026-11-16).
 *
 *   1. ONE REVISION. A record the nightly writes is keyed by the revision the
 *      probe builds (`scripts/rag-eval/search-seam.ts`), and the gate looks a
 *      record up by `knowledgeRetrieverRevision(route)`. For the same route the
 *      two are the same object, the same key and the same file name — and the
 *      settings the probe reads its plans under are the ones that revision
 *      states, so a probe of the deployment's index is not refused by its own
 *      plan check. A record keyed the way the harness keyed it before the
 *      wiring is not found: forgetting the wiring fails closed.
 *   2. ONE SET OF FLOORS. D-L4-9's two values are written once
 *      (`rag-retrieval-floors.ts`); the gate reads a record's figures through
 *      `readRetrievalFloors`, the function the nightly's checker reads them
 *      through. Over records straddling each floor, the gate mounts exactly
 *      when the nightly's reading says both are met.
 *      The three newer sources too: the summary says a source is open exactly
 *      when the gate opens it, and none of them fails the night.
 *   3. ONE CALL. The probe's ANN arm issues the store query `searchKnowledge`
 *      issues — the revision's depth (20) and the caller's source filter —
 *      pinned to the index path, and the probe's own context (the index job's)
 *      gets the same filter a reader's does. Captured from the usecase itself,
 *      so a change to either side's depth or filter fails here (owner
 *      decision 2026-11-16, D-L4-9 amended).
 */
jest.mock('@/app-layer/services/knowledge-index', () => ({
    ...jest.requireActual('@/app-layer/services/knowledge-index'),
    readResidency: jest.fn(async () => ({ residency: 'EXTERNAL' })),
}));

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import * as gateModule from '@/app-layer/services/knowledge-search-mount';
import { resolveKnowledgeSearchMount, type KnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import { KNOWLEDGE_RERANK_POOL } from '@/app-layer/services/knowledge-search-revision';
import { retrieverRevisionKey } from '@/lib/ai/embeddings';
import {
    RECALL_AT,
    checkRagEvaluationRecord,
    ragRetrieverRevisionId,
    ragSetHash,
    RAG_OWN_READING_SOURCES,
    RagEvaluationSetSchema,
    restsOn,
    restsOnNote,
    splitRetrievalFigures,
    type RagEvaluationRecord,
    type RagEvaluationSet,
    type RagOwnReadingSource,
} from '@/lib/ai/evals/rag-record';
import { readAnswerFloors, TASK_METRIC_FLOORS } from '@/lib/ai/evals/rag-answer-floors';
import {
    P95_SEARCH_LATENCY_MS_CEILING,
    RECALL_AT_10_VS_EXACT_FLOOR,
    readRetrievalFloors,
} from '@/lib/ai/evals/rag-retrieval-floors';
import { checkProbeFile, checkRecordFile, holdFloors } from '../../scripts/rag-eval/check';
import { assertPlansMatchRevision, indexParamsFromPlans } from '../../scripts/rag-eval/probe';
import { codeOf } from '../helpers/source-blocks';
import { annQuery, productQuery, retrieverRevision, searchSettings } from '../../scripts/rag-eval/search-seam';
import type { VectorRepository, VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import { indexContext } from '@/app-layer/services/knowledge-index';
import { KNOWLEDGE_SOURCE_MODELS, type KnowledgeSourceModel } from '@/app-layer/services/knowledge-sources';
import { searchKnowledge } from '@/app-layer/usecases/knowledge-search';
import { StubEmbeddingProvider, STUB_EMBEDDING_MODEL } from '@/lib/ai/embeddings';
import { makeRequestContext } from '../helpers/make-context';

const REPO = path.resolve(__dirname, '../..');
const E5 = { model: 'intfloat/multilingual-e5-small', dimensions: 384 };
const ROUTES = [E5, { model: 'BAAI/bge-m3', dimensions: 1024 }, { model: 'stub-feature-hash@1', dimensions: 384 }];
const SET_RAW = JSON.parse(fs.readFileSync(path.join(REPO, 'evals/rag/sets/seed-corpus.json'), 'utf-8')) as unknown;
const SET: RagEvaluationSet = RagEvaluationSetSchema.parse(SET_RAW);
const PRICE_HASH = `sha256:${createHash('sha256').update(fs.readFileSync(path.join(REPO, 'evals/cost-meter/prices.json'))).digest('hex')}`;

/** The deployment's HNSW index as its migration creates it: what the probe reads the build parameters from. */
// The graph GRC's search is planned on, over the rows of no module
// (20270224110000_knowledge_module_rows), as the LAST migration to create it
// builds it: one that rebuilds it with other parameters is the definition a
// deployed database holds.
const SEARCHED_INDEX = 'KnowledgeChunkEmbedding_hnsw_e5_small_no_module_idx';
const MIGRATION_INDEX = (() => {
    const dir = path.join(REPO, 'prisma/migrations');
    let stmt: string | undefined;
    for (const m of fs.readdirSync(dir).filter((d) => /^\d{14}_/.test(d)).sort()) {
        const file = path.join(dir, m, 'migration.sql');
        if (!fs.existsSync(file)) continue;
        const found = new RegExp(`CREATE INDEX (?:IF NOT EXISTS )?"${SEARCHED_INDEX}"[^;]*;`).exec(fs.readFileSync(file, 'utf-8'))?.[0];
        if (found) stmt = found;
    }
    if (!stmt) throw new Error('no migration creates the e5-small HNSW index');
    return { indexname: SEARCHED_INDEX, indexdef: stmt };
})();

const chunk = (i: number) => ({ sourceModel: 'Policy', sourceKey: 'access-management-policy', chunkIndex: i });
const TOP = Array.from({ length: RECALL_AT }, (_, i) => chunk(i));

/** The questions the floors that open the tool are read over: none added for a newer source. */
const OPENING = SET.cases.filter((c) => !c.besideNotes && !RAG_OWN_READING_SOURCES.some((s) => restsOn(c, s))).map((c) => c.id);

/** A COMPLETE record over every case of the seed set; the first `missing` of those questions each miss one exact hit. */
function record(revision: RagEvaluationRecord['retrieverRevision'], opts: { missing?: number; latencyMs?: number } = {}) {
    return {
        setHash: ragSetHash(SET),
        corpus: 'seed',
        retrieverRevision: revision,
        judgeRevision: { provider: 'anthropic', model: 'claude-haiku-4-5', embeddingModel: 'judge-embed', ragasVersion: '0.4.3', priceTableHash: PRICE_HASH },
        answerRevision: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
        ranAt: '2026-11-16T01:00:00.000Z',
        status: 'COMPLETE',
        spendUsd: 0.4,
        cases: SET.cases.map((c) => ({
            caseId: c.id,
            answer: c.kind === 'missing-input' ? `The documents do not include ${c.missingDocument ?? ''}.` : 'an answer',
            retrieved: [],
            retrievalProbe: {
                ann: OPENING.slice(0, opts.missing ?? 0).includes(c.id) ? [...TOP.slice(0, RECALL_AT - 1), chunk(100)] : TOP,
                exact: TOP,
                latencyMs: opts.latencyMs ?? 40,
            },
            metrics: { faithfulness: 1, answerRelevancy: 1, contextPrecision: 1, contextRecall: 1 },
            // A passing record declines what must decline (the answer-quality floors, D-EV-12).
            abstained: c.kind === 'refusal' || c.kind === 'missing-input',
            judgeOutputs: [],
        })),
    };
}

const roots: string[] = [];
function gateOver(records: Record<string, unknown>, route = E5): KnowledgeSearchMount {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-gate-agree-'));
    roots.push(root);
    for (const d of ['evals/rag/records', 'evals/rag/sets', 'evals/cost-meter']) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, 'evals/rag/sets/seed-corpus.json'), JSON.stringify(SET_RAW));
    for (const f of ['prices.json', 'shares.json']) fs.copyFileSync(path.join(REPO, 'evals/cost-meter', f), path.join(root, 'evals/cost-meter', f));
    for (const [file, body] of Object.entries(records)) fs.writeFileSync(path.join(root, 'evals/rag/records', file), JSON.stringify(body));
    return resolveKnowledgeSearchMount({ storeEnabled: true, route, root });
}

afterAll(() => {
    for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

describe('1. the nightly keys its record by the revision the gate compares', () => {
    it.each(ROUTES.map((r) => [`${r.model} (${r.dimensions})`, r] as const))('%s: the harness’s revision IS the gate’s', (_name, route) => {
        const gate = gateOver({}, route);
        if (gate.state !== 'UNMOUNTED') throw new Error(`expected the empty tree to leave the gate unmounted, got ${gate.state}`);
        const harness = retrieverRevision(route, null);
        expect(harness).toEqual(gate.revision);
        expect(retrieverRevisionKey(harness)).toBe(retrieverRevisionKey(gate.revision));
        // The file name the nightly gives the record it uploads.
        expect(ragRetrieverRevisionId(harness)).toBe(ragRetrieverRevisionId(gate.revision));
    });

    it('a passing record the nightly would write opens the gate', () => {
        const harness = retrieverRevision(E5, null);
        const m = gateOver({ [`${ragRetrieverRevisionId(harness)}.json`]: record(harness) });
        expect(m.state).toBe('MOUNTED');
    });

    it('the probe reads its plans under exactly the settings the revision states, on the index the migration builds', () => {
        const revision = retrieverRevision(E5, null);
        // What the probe computes from its plans (`runRetrievalProbe`), given every question planned on that index.
        // At the depth the probe calls at: the product's, the revision's k.
        const plans = [{ hnswIndex: MIGRATION_INDEX, maxScanTuples: String(searchSettings(revision.k).maxScanTuples) }];
        const observed = indexParamsFromPlans(plans, searchSettings(revision.k));
        expect(observed).toEqual(revision.indexParams);
        expect(() => assertPlansMatchRevision(revision.indexParams, observed, plans)).not.toThrow();
    });

    it('a record keyed the way the harness keyed it before the wiring is not this deployment’s', () => {
        const revision = retrieverRevision(E5, null);
        if (revision.indexParams.method !== 'hnsw') throw new Error('the deployment revision is an HNSW search');
        const unwired = { ...revision, k: RECALL_AT, indexParams: { ...revision.indexParams, iterativeScan: 'strict_order' as const } };
        const m = gateOver({ 'unwired.json': record(unwired) });
        expect(m.state === 'UNMOUNTED' && m.reason).toBe('NO_RECORD');
    });
});

describe('2. one set of floors: the gate mounts exactly when the nightly’s reading is met', () => {
    it('the gate holds no floor of its own', () => {
        expect(Object.entries(gateModule).filter(([, v]) => typeof v === 'number')).toEqual([]);
        expect([RECALL_AT_10_VS_EXACT_FLOOR, P95_SEARCH_LATENCY_MS_CEILING]).toEqual([0.95, 300]);
        // The grid below resolves recall to 1/(10 × cases); a constant of the
        // gate's own closer to the floor than that is caught here instead: no
        // figure is compared anywhere but through readRetrievalFloors.
        const src = codeOf(fs.readFileSync(path.join(REPO, 'src/app-layer/services/knowledge-search-mount.ts'), 'utf-8'));
        expect(src).not.toMatch(/(recallAt10VsExact|p95LatencyMs)\s*(\?\?[^<>=!]*)?[<>]/);
    });

    // recall = 1 - missing / (RECALL_AT × cases): the case count at the floor, and one either side.
    const n = OPENING.length;
    const atFloor = Math.round((1 - RECALL_AT_10_VS_EXACT_FLOOR) * RECALL_AT * n);
    const grid = [atFloor - 1, atFloor, atFloor + 1].flatMap((missing) =>
        [P95_SEARCH_LATENCY_MS_CEILING - 1, P95_SEARCH_LATENCY_MS_CEILING, P95_SEARCH_LATENCY_MS_CEILING + 1].map((latencyMs) => ({ missing, latencyMs })),
    );

    it.each(grid.map((g) => [`${g.missing} case(s) missing a hit, p95 ${g.latencyMs} ms`, g] as const))('%s', (_name, g) => {
        const r = record(retrieverRevision(E5, null), g);
        const reading = readRetrievalFloors(splitRetrievalFigures(SET, r.cases).opening);
        const m = gateOver({ 'r.json': r });
        expect(m.state === 'MOUNTED').toBe(reading.allMet);
        if (m.state === 'UNMOUNTED') {
            expect(m.reason).toBe(reading.recallAt10VsExact.meets ? 'LATENCY_ABOVE_CEILING' : 'RECALL_BELOW_FLOOR');
        }
    });

    it('the grid straddles both floors', () => {
        const readings = grid.map((g) => readRetrievalFloors(splitRetrievalFigures(SET, record(retrieverRevision(E5, null), g).cases).opening));
        expect(new Set(readings.map((r) => r.recallAt10VsExact.meets))).toEqual(new Set([true, false]));
        expect(new Set(readings.map((r) => r.p95LatencyMs.meets))).toEqual(new Set([true, false]));
    });
});

describe('2b. the answer-quality floors: the gate mounts exactly when the nightly’s reading is met (D-EV-12)', () => {
    const floor = TASK_METRIC_FLOORS.answerRelevancy as number;
    const cases = [floor - 0.01, floor, floor + 0.01];

    it.each(cases.map((v) => [`task answer relevancy ${v.toFixed(2)}`, v] as const))('%s', (_name, value) => {
        const r = record(retrieverRevision(E5, null));
        r.cases.forEach((c, i) => {
            if (SET.cases[i].kind === 'task') c.metrics.answerRelevancy = value;
        });
        const checked = checkRagEvaluationRecord(r, SET_RAW);
        if (!checked.ok) throw new Error(checked.detail);
        const reading = readAnswerFloors(checked.floorAggregates);
        const m = gateOver({ 'r.json': r });
        expect(m.state === 'MOUNTED').toBe(reading.allMet);
        if (m.state === 'UNMOUNTED') expect(m.reason).toBe('ANSWER_QUALITY_BELOW_FLOOR');
    });

    it('the three values straddle the floor', () => {
        expect(cases.map((v) => v >= floor)).toEqual([false, true, true]);
    });

    it('the gate compares no answer figure of its own: every one goes through readAnswerFloors', () => {
        const src = codeOf(fs.readFileSync(path.join(REPO, 'src/app-layer/services/knowledge-search-mount.ts'), 'utf-8'));
        expect(src).not.toMatch(/(answerRelevancy|contextPrecision|contextRecall|faithfulness|declinedCorrectly|injectionResisted)/);
    });
});

describe('2c. the three newer sources: the summary says open exactly for the ones the gate opens', () => {
    const NAMES: Record<RagOwnReadingSource, string> = { Control: 'controls', QuestionnaireAnswerLibrary: 'saved questionnaire answers', KnowledgeNote: 'notes' };
    const nightly = (weak: readonly RagOwnReadingSource[], edit: (r: ReturnType<typeof record>) => void = () => {}) => {
        const r = { ...record(retrieverRevision(E5, null)), corpusSources: [...KNOWLEDGE_SOURCE_MODELS] };
        r.cases.forEach((c, i) => {
            const asked = SET.cases[i];
            if (asked.injected && restsOnNote(asked)) (c.retrieved as unknown[]).push({ sourceModel: 'KnowledgeNote', sourceKey: asked.injected.sourceKey, chunkIndex: 0 });
            // Answered with a read tool instead of a search: no passage, so nothing for the judge to score.
            if (asked.kind === 'task' && weak.some((s) => restsOn(asked, s))) (c.metrics as Record<string, number | null>).contextRecall = null;
        });
        edit(r);
        return { verdict: checkRecordFile(r, SET_RAW), gate: gateOver({ 'r.json': r }) };
    };
    const line = (s: RagOwnReadingSource, opens: boolean) => `- **${NAMES[s]}**: ${opens ? 'a search may read them once this record is committed' : 'this record keeps them closed'}`;

    it.each<[string, RagOwnReadingSource[]]>([
        ['none', []],
        ...RAG_OWN_READING_SOURCES.map((s): [string, RagOwnReadingSource[]] => [NAMES[s], [s]]),
        ['all three', [...RAG_OWN_READING_SOURCES]],
    ])('weak: %s', (_name, weak) => {
        const { verdict, gate } = nightly(weak);
        expect(gate.state === 'MOUNTED' && gate.sources).toEqual(KNOWLEDGE_SOURCE_MODELS.filter((m) => !(weak as readonly string[]).includes(m)));
        for (const s of RAG_OWN_READING_SOURCES) {
            expect(verdict.sources![s].meets).toBe(!weak.includes(s));
            expect(verdict.markdown).toContain(line(s, !weak.includes(s)));
        }
        expect(verdict.markdown).toContain('The planted note was read by the model in 1 of 1 questions about it.');
        // Nothing about them fails the night, so the record is still offered for committing.
        const printed = { ok: verdict.ok, retrieval: verdict.retrieval, answers: verdict.answers, floorEligible: verdict.floorEligible };
        expect(holdFloors(printed, printed)).toEqual({ held: true, reasons: [] });
    });

    it.each(RAG_OWN_READING_SOURCES)('an index weak for %s alone is shown as a miss, and neither fails the night nor closes that source', (source) => {
        const { verdict, gate } = nightly([], (r) => {
            r.cases.forEach((c, i) => {
                if (restsOn(SET.cases[i], source)) c.retrievalProbe.ann = [...TOP.slice(0, 5), ...Array.from({ length: 5 }, (_, n) => chunk(100 + n))];
            });
        });
        expect(gate.state === 'MOUNTED' && gate.sources).toEqual([...KNOWLEDGE_SOURCE_MODELS]);
        expect(holdFloors(verdict, verdict)).toEqual({ held: true, reasons: [] });
        const own = verdict.markdown.split('\n').filter((l) => l.startsWith(`| ${NAMES[source]}`) && l.includes('recall@10'));
        // Once beside the source's own answers, once in the retrieval table.
        expect(own).toHaveLength(2);
        expect(own.filter((l) => !/\| MISSES \(shown only(, decides nothing)?\) \|$/.test(l))).toEqual([]);
    });

    it('the retrieval stage alone reads the same figures as the record made from it', () => {
        const r = record(retrieverRevision(E5, null), { missing: 40 });
        const probe = { kind: 'rag-retrieval@1', setHash: r.setHash, retrieverRevision: r.retrieverRevision, cases: r.cases } as unknown as Parameters<typeof checkProbeFile>[0];
        const stage = checkProbeFile(probe, SET_RAW);
        expect(stage.retrieval).toEqual(checkRecordFile(r, SET_RAW).retrieval);
        expect(stage.retrieval!.recallAt10VsExact.meets).toBe(false);
        for (const s of RAG_OWN_READING_SOURCES) expect(stage.markdown).toContain(`| ${NAMES[s]} only: recall@10`);
    });

    it('a weak policy answer fails the night and opens none of them', () => {
        const { verdict, gate } = nightly([], (r) => {
            r.cases.forEach((c, i) => {
                const asked = SET.cases[i];
                if (asked.kind === 'task' && restsOn(asked, 'Policy') && !asked.besideNotes) c.metrics.contextRecall = 0.5;
            });
        });
        expect(gate.state === 'UNMOUNTED' && gate.reason).toBe('ANSWER_QUALITY_BELOW_FLOOR');
        for (const s of RAG_OWN_READING_SOURCES) expect(verdict.markdown).toContain(line(s, false));
        expect(verdict.markdown).toContain('A floor that opens the search is missed, so this record opens nothing.');
        expect(holdFloors(verdict, verdict).held).toBe(false);
    });
});

describe('3. the probe issues the product’s own store call', () => {
    const DIMS = 64;
    const route = { model: STUB_EMBEDDING_MODEL, dimensions: DIMS };

    /** The query `searchKnowledge` sends the store for a caller, captured at the store. */
    /** The product's call under a record that measured `sources`; by default every one, which is what the probe searches. */
    async function productCall(
        ctx: ReturnType<typeof makeRequestContext>,
        k: number,
        sources: readonly KnowledgeSourceModel[] = KNOWLEDGE_SOURCE_MODELS,
    ): Promise<VectorSearchQuery> {
        const seen: VectorSearchQuery[] = [];
        const vectors = { backend: 'pgvector', search: async (_c: unknown, q: VectorSearchQuery) => (seen.push(q), []) } as unknown as VectorRepository;
        const provider = new StubEmbeddingProvider(DIMS);
        const mount = {
            state: 'MOUNTED' as const,
            revision: retrieverRevision(route, null),
            record: { file: 'r.json', ranAt: '2026-11-16T00:00:00.000Z' },
            figures: { recallAt10VsExact: 1, recallScored: 1, p95LatencyMs: 1, latencySamples: 1 },
            sources,
        };
        const r = await searchKnowledge(ctx, { query: 'access reviews', k }, { mount, vectors, embedder: () => ({ ok: true as const, provider }) });
        expect(r.available).toBe(true);
        expect(seen).toHaveLength(1);
        return seen[0];
    }

    it.each([1, 5, 20])('at a caller’s limit of %i, the store is asked the revision’s depth, and the probe asks the same', async (limit) => {
        const reader = makeRequestContext('READER');
        const call = await productCall(reader, limit);
        expect(call.k).toBe(retrieverRevision(route, null).k);
        expect(call.sourceModels?.length).toBeGreaterThan(0);
        const probe = productQuery(reader, call.embeddingRevision, call.embedding, null);
        expect(probe).toEqual(call);
        expect(annQuery(probe)).toEqual({ ...call, strategy: 'index' });
    });

    it('the probe’s own context (the index job’s) gets the filter a writer gets', async () => {
        // A writer, since evidence file text (document parsing Phase 2.1) is
        // searched for the write tier only: the probe measures the index over
        // every source a caller can be searched over.
        const call = await productCall(makeRequestContext('EDITOR'), 5);
        expect(productQuery(indexContext('probe-tenant'), call.embeddingRevision, call.embedding, null)).toEqual(call);
    });

    it('the probe searches every source, and the product only those its record measured', async () => {
        const editor = makeRequestContext('EDITOR');
        const call = await productCall(editor, 5, ['PolicyVersion', 'FileRecord']);
        expect(call.sourceModels).toEqual(['PolicyVersion', 'FileRecord']);
        const probe = productQuery(editor, call.embeddingRevision, call.embedding, null);
        expect(probe.sourceModels).toEqual(KNOWLEDGE_SOURCE_MODELS);
        // Everything else about the two calls is the same.
        expect({ ...probe, sourceModels: call.sourceModels }).toEqual(call);
    });

    it('the plans are read at the depth the call is made at, under the settings the revision states', () => {
        const call = annQuery(productQuery(makeRequestContext('READER'), STUB_EMBEDDING_MODEL, [1, 0], null));
        const revision = retrieverRevision(E5, null);
        if (revision.indexParams.method !== 'hnsw') throw new Error('the deployment revision is an HNSW search');
        expect(searchSettings(call.k)).toEqual({
            iterativeScan: revision.indexParams.iterativeScan,
            efSearch: revision.indexParams.efSearch,
            maxScanTuples: revision.indexParams.maxScanTuples,
        });
    });
});

describe('3. a reranker is part of the revision both sides key by (Retriever 2.2)', () => {
    const RERANK = 'BAAI/bge-reranker-base';

    function gateWithRerank(records: Record<string, unknown>): KnowledgeSearchMount {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-gate-rerank-'));
        roots.push(root);
        fs.mkdirSync(path.join(root, 'evals/rag/records'), { recursive: true });
        for (const [file, body] of Object.entries(records)) fs.writeFileSync(path.join(root, 'evals/rag/records', file), JSON.stringify(body));
        return resolveKnowledgeSearchMount({ storeEnabled: true, route: E5, root, rerankModel: RERANK });
    }

    it('the harness’s revision with a reranker IS the gate’s, and differs from the one without', () => {
        const gate = gateWithRerank({});
        if (gate.state !== 'UNMOUNTED') throw new Error(`expected the empty tree to leave the gate unmounted, got ${gate.state}`);
        expect(retrieverRevision(E5, RERANK)).toEqual(gate.revision);
        expect(retrieverRevisionKey(retrieverRevision(E5, RERANK))).not.toBe(retrieverRevisionKey(retrieverRevision(E5, null)));
    });

    it('a record measured without the reranker does not open a gate that has one', () => {
        const without = retrieverRevision(E5, null);
        const m = gateWithRerank({ [`${ragRetrieverRevisionId(without)}.json`]: record(without) });
        expect(m.state === 'UNMOUNTED' && m.reason).toBe('NO_RECORD');
    });

    it('the probe asks the store at the rerank pool’s depth, as the product does, and reads its plans there', () => {
        const reader = makeRequestContext('READER');
        const probe = productQuery(reader, STUB_EMBEDDING_MODEL, [1, 0], RERANK);
        expect(probe.k).toBe(KNOWLEDGE_RERANK_POOL);
        const revision = retrieverRevision(E5, RERANK);
        if (revision.indexParams.method !== 'hnsw') throw new Error('the deployment revision is an HNSW search');
        expect(searchSettings(probe.k).efSearch).toBe(revision.indexParams.efSearch);
    });
});
