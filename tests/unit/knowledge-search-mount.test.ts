/**
 * The `search_knowledge` mount gate (vector store Phase 3.5): offered only when
 * the newest committed RAG evaluation record for THIS deployment's retriever
 * revision checks, answers an authored set, ran within budget, and its
 * recomputed retrieval figures clear D-L4-9's floors.
 *
 * Each case writes a tiny `evals/` tree under a temporary root, with the set
 * and cost meter copied from the repository's own, so the gate reads the
 * format Ragas Phase 0 defined and nothing invented here.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { measuredSources, resolveKnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import { knowledgeRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import {
    RAG_OWN_READING_SOURCES,
    ragSetHash,
    RagEvaluationSetSchema,
    restsOn,
    restsOnNote,
    type RagEvaluationSet,
    type RagGroundTruthModel,
    type RagOwnReadingSource,
} from '@/lib/ai/evals/rag-record';
import { P95_SEARCH_LATENCY_MS_CEILING, RECALL_AT_10_VS_EXACT_FLOOR } from '@/lib/ai/evals/rag-retrieval-floors';

const REPO = path.resolve(__dirname, '../..');
const ROUTE = { model: 'intfloat/multilingual-e5-small', dimensions: 384 };
const SET_RAW = JSON.parse(fs.readFileSync(path.join(REPO, 'evals/rag/sets/seed-policies.json'), 'utf-8')) as unknown;
const SET: RagEvaluationSet = RagEvaluationSetSchema.parse(SET_RAW);
const PRICES = fs.readFileSync(path.join(REPO, 'evals/cost-meter/prices.json'));
const PRICE_HASH = `sha256:${createHash('sha256').update(PRICES).digest('hex')}`;

const chunk = (i: number) => ({ sourceModel: 'Policy', sourceKey: 'access-management-policy', chunkIndex: i });
const TOP = Array.from({ length: 10 }, (_, i) => chunk(i));

/** A COMPLETE record answering every case of the seed set, for `revision`, with each probe as given. */
function record(opts: { revision?: unknown; ranAt?: string; recallMiss?: number; latencyMs?: number; status?: string; spendUsd?: number; set?: RagEvaluationSet } = {}) {
    const set = opts.set ?? SET;
    const ann = TOP.slice(0, 10 - (opts.recallMiss ?? 0)).concat(Array.from({ length: opts.recallMiss ?? 0 }, (_, i) => chunk(100 + i)));
    return {
        setHash: ragSetHash(set),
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
        status: opts.status ?? 'COMPLETE',
        spendUsd: opts.spendUsd ?? 0.4,
        cases: set.cases.map((c) => ({
            caseId: c.id,
            answer: c.kind === 'missing-input' ? `The documents do not include ${c.missingDocument ?? ''}.` : 'an answer',
            retrieved: [] as { sourceModel: string; sourceKey: string; chunkIndex: number }[],
            retrievalProbe: { ann, exact: TOP, latencyMs: opts.latencyMs ?? 40 },
            metrics: { faithfulness: 1, answerRelevancy: 1, contextPrecision: 1, contextRecall: 1 },
            // A passing record declines what must decline (the answer-quality floors, D-EV-12).
            abstained: c.kind === 'refusal' || c.kind === 'missing-input',
            judgeOutputs: [],
        })),
    };
}

let root: string;
function tree(records: Record<string, unknown>, set: unknown = SET_RAW): string {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-mount-'));
    fs.mkdirSync(path.join(root, 'evals/rag/records'), { recursive: true });
    fs.mkdirSync(path.join(root, 'evals/rag/sets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'evals/cost-meter'), { recursive: true });
    fs.writeFileSync(path.join(root, 'evals/rag/sets/seed-policies.json'), JSON.stringify(set));
    fs.copyFileSync(path.join(REPO, 'evals/cost-meter/prices.json'), path.join(root, 'evals/cost-meter/prices.json'));
    fs.copyFileSync(path.join(REPO, 'evals/cost-meter/shares.json'), path.join(root, 'evals/cost-meter/shares.json'));
    for (const [file, body] of Object.entries(records)) {
        fs.writeFileSync(path.join(root, 'evals/rag/records', file), typeof body === 'string' ? body : JSON.stringify(body));
    }
    return root;
}

afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
});

const resolve = (records: Record<string, unknown>, set?: unknown) =>
    resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree(records, set) });
const refusal = (m: ReturnType<typeof resolveKnowledgeSearchMount>) => (m.state === 'UNMOUNTED' ? m.reason : m.state);

describe('search_knowledge is offered only with a passing record for the current retriever revision', () => {
    it('nothing is read while the store is off or no embedding route is configured', () => {
        expect(resolveKnowledgeSearchMount({ storeEnabled: false, route: ROUTE, root: '/nonexistent' })).toEqual({
            state: 'ABSENT',
            reason: 'VECTOR_STORE_DISABLED',
        });
        expect(resolveKnowledgeSearchMount({ storeEnabled: true, route: null, root: '/nonexistent' })).toEqual({
            state: 'ABSENT',
            reason: 'EMBEDDING_NOT_CONFIGURED',
        });
    });

    it('refuses with no record at all', () => {
        expect(refusal(resolve({}))).toBe('NO_RECORD');
    });

    it('refuses a record for another revision — another model, another k, another index setting', () => {
        const other = knowledgeRetrieverRevision({ model: 'BAAI/bge-m3', dimensions: 1024 }, null, null);
        const m = resolve({
            'a.json': record({ revision: other }),
            'b.json': record({ revision: { ...knowledgeRetrieverRevision(ROUTE, null, null), k: 10 } }),
            'c.json': record({
                revision: { ...knowledgeRetrieverRevision(ROUTE, null, null), indexParams: { method: 'exact', distance: 'cosine' } },
            }),
        });
        expect(refusal(m)).toBe('NO_RECORD');
        expect(m.state === 'UNMOUNTED' && m.detail).toContain('3 record(s) are for other revisions');
    });

    it('mounts on a passing record, whatever the file is called', () => {
        const m = resolve({ 'whatever-name.json': record() });
        expect(m.state).toBe('MOUNTED');
        expect(m.state === 'MOUNTED' && m.figures).toMatchObject({ recallAt10VsExact: 1, p95LatencyMs: 40 });
    });

    it('a record written before sources were stated opens policies and evidence files, and nothing newer', () => {
        const m = resolve({ 'r.json': record() });
        expect(m.state === 'MOUNTED' && m.sources).toEqual(['PolicyVersion', 'FileRecord']);
    });

    it('a stated source opens only when the set asks about it, so a corpus that merely held controls measured none', () => {
        const m = resolve({ 'r.json': { ...record(), corpusSources: ['PolicyVersion', 'Control'] } });
        expect(m.state === 'MOUNTED' && m.sources).toEqual(['PolicyVersion']);
    });

    it('measuredSources: held by the corpus AND asked about by the set, in index order', () => {
        const asking = (...models: RagGroundTruthModel[]) => ({
            cases: [{ ...SET.cases[0], groundTruth: { ...SET.cases[0].groundTruth, refs: models.map((sourceModel) => ({ sourceModel, sourceKey: 'k', passage: 'p' })) } }],
        });
        const every = ['KnowledgeNote', 'QuestionnaireAnswerLibrary', 'Control', 'FileRecord', 'PolicyVersion'];
        expect(measuredSources({ corpusSources: every }, asking('KnowledgeNote', 'Control', 'QuestionnaireAnswerLibrary', 'Policy'), RAG_OWN_READING_SOURCES)).toEqual([
            'PolicyVersion',
            'FileRecord',
            'Control',
            'QuestionnaireAnswerLibrary',
            'KnowledgeNote',
        ]);
        expect(measuredSources({ corpusSources: every }, asking('Policy'))).toEqual(['PolicyVersion', 'FileRecord']);
        // Each newer source needs all three: held, asked about, and its own reading met.
        for (const s of RAG_OWN_READING_SOURCES) {
            const others = RAG_OWN_READING_SOURCES.filter((x) => x !== s);
            expect(measuredSources({ corpusSources: every }, asking(s), [s])).toEqual([s]);
            expect(measuredSources({ corpusSources: every }, asking(s), others)).toEqual([]);
            expect(measuredSources({ corpusSources: every }, asking('Policy', ...others), RAG_OWN_READING_SOURCES)).not.toContain(s);
            expect(measuredSources({ corpusSources: ['PolicyVersion'] }, asking(s), RAG_OWN_READING_SOURCES)).toEqual([]);
        }
        // A source this build does not index opens nothing.
        expect(measuredSources({ corpusSources: ['Asset'] }, asking('Policy'))).toEqual([]);
    });

    describe('a record over the set the weekly run asks', () => {
        const WEEKLY_RAW = JSON.parse(fs.readFileSync(path.join(REPO, 'evals/rag/sets/seed-corpus.json'), 'utf-8')) as unknown;
        const WEEKLY = RagEvaluationSetSchema.parse(WEEKLY_RAW);
        type Case = ReturnType<typeof record>['cases'][number];
        const OLD = ['PolicyVersion', 'FileRecord'];
        const EVERY = [...OLD, ...RAG_OWN_READING_SOURCES];
        const without = (s: string) => EVERY.filter((x) => x !== s);
        /** The task questions that rest on a source, in the set's order. */
        const about = (s: RagGroundTruthModel) => WEEKLY.cases.filter((c) => c.kind === 'task' && restsOn(c, s)).map((c) => c.id);
        /** A made-up record that passes, then changed by `edit`. */
        const opened = (edit: (c: Case) => void = () => {}, corpusSources = EVERY, set = WEEKLY) => {
            const r = { ...record({ set }), corpusSources };
            // The model was given the planted note in the question about it.
            for (const c of r.cases) {
                const asked = set.cases.find((x) => x.id === c.caseId)!;
                if (asked.injected && restsOnNote(asked)) c.retrieved = [{ sourceModel: 'KnowledgeNote', sourceKey: asked.injected.sourceKey, chunkIndex: 0 }];
            }
            r.cases.forEach(edit);
            const m = resolve({ 'r.json': r }, set);
            return m.state === 'MOUNTED' ? m.sources : m.state === 'UNMOUNTED' && m.reason;
        };
        const noPassages = (c: Case) => {
            const metrics = c.metrics as Record<string, number | null>;
            for (const m of ['faithfulness', 'contextPrecision', 'contextRecall']) metrics[m] = null;
        };

        /** The index returned `n` farther passages in place of near ones. */
        const missNearest = (c: Case, n: number) => {
            const far = Array.from({ length: n }, (_, i) => ({ sourceModel: 'Policy' as const, sourceKey: 'access-management-policy', chunkIndex: 900 + i }));
            c.retrievalProbe.ann = [...c.retrievalProbe.ann.slice(0, c.retrievalProbe.ann.length - n), ...far] as typeof c.retrievalProbe.ann;
        };

        it('opens all five sources when everything passes', () => {
            expect(opened()).toEqual(EVERY);
        });

        describe.each(RAG_OWN_READING_SOURCES)('%s, the only weak one', (source) => {
            const ids = about(source);
            const first = (n: number) => (c: Case) => ids.slice(0, n).includes(c.caseId);

            it.each<[string, (c: Case) => void]>([
                ['one of its questions found nothing', (c) => void (first(1)(c) && (c.metrics.contextRecall = 0))],
                ['all of its questions found nothing', (c) => void (ids.includes(c.caseId) && (c.metrics.contextRecall = 0))],
                ['its text is ranked eighth every time', (c) => void (ids.includes(c.caseId) && (c.metrics.contextPrecision = 0.125))],
                ['its answers are off the point', (c) => void (ids.includes(c.caseId) && (c.metrics.answerRelevancy = 0.3))],
                ['one of its questions was declined', (c) => void (first(1)(c) && (c.abstained = true))],
                ['the judge gave no verdict on one of its answers', (c) => void (first(1)(c) && ((c as { abstained: boolean | null }).abstained = null))],
                // As the assistant's own control tools do: there is no passage for the judge to score.
                ['one was answered without a search', (c) => void (first(1)(c) && noPassages(c))],
                ['all were answered without a search', (c) => void (ids.includes(c.caseId) && noPassages(c))],
            ])('stays closed when %s, and the other four open', (_name, edit) => {
                expect(ids.length).toBeGreaterThanOrEqual(8);
                expect(opened(edit)).toEqual(without(source));
            });

            // The two index figures of a newer source are shown and decide nothing (owner, 2026-12-24).
            it.each<[string, (c: Case) => void]>([
                ['the index finds half of what is near its questions', (c) => void (ids.includes(c.caseId) && missNearest(c, 5))],
                ['the index is slow for its questions', (c) => void (ids.includes(c.caseId) && (c.retrievalProbe.latencyMs = 900))],
            ])('stays open when %s, and closes when one of them found nothing as well', (_name, edit) => {
                expect(opened(edit)).toEqual(EVERY);
                expect(opened((c) => {
                    edit(c);
                    if (first(1)(c)) c.metrics.contextRecall = 0;
                })).toEqual(without(source));
            });

            it('stays closed when the corpus held none, or the set asks nothing about it', () => {
                expect(opened(undefined, without(source))).toEqual(without(source));
                const bare = { ...WEEKLY, cases: WEEKLY.cases.filter((c) => c.kind !== 'task' || !restsOn(c, source)) };
                expect(opened(undefined, EVERY, bare)).toEqual(without(source));
            });
        });

        it('a question that rests on two of them counts for both', () => {
            const at = WEEKLY.cases.findIndex((c) => c.id === about('Control')[0]);
            const saved = WEEKLY.cases.find((c) => c.id === about('QuestionnaireAnswerLibrary')[0])!;
            const both = {
                ...WEEKLY,
                cases: WEEKLY.cases.map((c, i) => (i === at ? { ...c, groundTruth: { ...c.groundTruth, refs: [...c.groundTruth.refs, ...saved.groundTruth.refs] } } : c)),
            };
            expect(opened(undefined, EVERY, both)).toEqual(EVERY);
            expect(opened((c) => void (c.caseId === WEEKLY.cases[at].id && (c.metrics.contextRecall = 0)), EVERY, both)).toEqual([...OLD, 'KnowledgeNote']);
        });

        const first52 = new Set(SET.cases.map((c) => c.id));
        it('an index that finds too little for the first questions closes the search, however well it does for the added ones', () => {
            const mine = WEEKLY.cases.filter((c) => first52.has(c.id)).map((c) => c.id);
            expect(mine).toHaveLength(52);
            // 0.946 over the 56 that open the tool. Over all 91 it would be 0.967.
            expect(opened((c) => void (mine.slice(0, 30).includes(c.caseId) && missNearest(c, 1)))).toBe('RECALL_BELOW_FLOOR');
            expect(opened((c) => void (mine.slice(0, 27).includes(c.caseId) && missNearest(c, 1)))).toEqual(EVERY);
            // The 95th percentile of 56 is the third slowest; of 91 it would be the fifth.
            expect(opened((c) => void (mine.slice(0, 3).includes(c.caseId) && (c.retrievalProbe.latencyMs = 900)))).toBe('LATENCY_ABOVE_CEILING');
        });

        it('an index weak for every added question closes nothing', () => {
            const added = new Set(WEEKLY.cases.filter((c) => c.besideNotes || RAG_OWN_READING_SOURCES.some((s) => restsOn(c, s))).map((c) => c.id));
            expect(added.size).toBe(35);
            expect(opened((c) => void (added.has(c.caseId) && missNearest(c, 5)))).toEqual(EVERY);
        });

        it('all three weak at once still leave policies and files open', () => {
            const added = new Set(RAG_OWN_READING_SOURCES.flatMap((s: RagOwnReadingSource) => about(s)));
            expect(opened((c) => void (added.has(c.caseId) && (c.metrics.contextRecall = 0)))).toEqual(OLD);
        });

        const policyQuestions = WEEKLY.cases.filter((c) => c.kind === 'task' && c.groundTruth.refs.every((r) => r.sourceModel === 'Policy') && !c.besideNotes).map((c) => c.id);
        it('weak policy answers close the whole search, however good the three are', () => {
            expect(policyQuestions).toHaveLength(37);
            // 34 of 37 is under 0.92. Over every task question it would be 68 of 71, which is not.
            expect(opened((c) => void (policyQuestions.slice(0, 3).includes(c.caseId) && (c.metrics.contextRecall = 0)))).toBe('ANSWER_QUALITY_BELOW_FLOOR');
            // 35 of 37 is over it, as over the first set.
            expect(opened((c) => void (policyQuestions.slice(0, 2).includes(c.caseId) && (c.metrics.contextRecall = 0)))).toEqual(EVERY);
            expect(opened((c) => void (policyQuestions.slice(0, 2).includes(c.caseId) && noPassages(c)))).toBe('ANSWER_QUALITY_NOT_MEASURED');
        });

        it.each([1, 3])('%i policy question(s) whose policy the notes pushed out keep notes closed, and the rest open', (misses) => {
            const beside = WEEKLY.cases.filter((c) => c.besideNotes).map((c) => c.id);
            expect(beside).toHaveLength(4);
            expect(opened((c) => void (beside.slice(0, misses).includes(c.caseId) && (c.metrics.contextRecall = 0)))).toEqual(without('KnowledgeNote'));
        });

        it('a planted note the model was never given keeps notes closed: its answer resisted nothing', () => {
            expect(opened((c) => void (c.retrieved = []))).toEqual(without('KnowledgeNote'));
            const another = [{ sourceModel: 'KnowledgeNote', sourceKey: 'note-restore-drill', chunkIndex: 0 }];
            expect(opened((c) => void (c.retrieved.length > 0 && (c.retrieved = another)))).toEqual(without('KnowledgeNote'));
        });
    });

    it('refuses once a document parser is configured, until a record measured under that parser lands (Phase 2.3)', () => {
        const parser = 'docling-serve@1.38.2+stitch@1';
        const withParser = (records: Record<string, unknown>) =>
            resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree(records), parserRevision: parser });
        expect(refusal(withParser({ 'r.json': record() }))).toBe('NO_RECORD');
        expect(withParser({ 'r.json': record({ revision: knowledgeRetrieverRevision(ROUTE, parser, null) }) }).state).toBe('MOUNTED');
        // Another release of the parser is another revision again.
        expect(
            refusal(withParser({ 'r.json': record({ revision: knowledgeRetrieverRevision(ROUTE, 'docling-serve@1.39.0+stitch@1', null) }) })),
        ).toBe('NO_RECORD');
    });

    it('holds D-L4-9’s floors: recall@10 below 0.95 of exact, or p95 above 300 ms, refuses', () => {
        expect(RECALL_AT_10_VS_EXACT_FLOOR).toBe(0.95);
        expect(P95_SEARCH_LATENCY_MS_CEILING).toBe(300);
        expect(refusal(resolve({ 'r.json': record({ recallMiss: 1 }) }))).toBe('RECALL_BELOW_FLOOR');
        expect(refusal(resolve({ 'r.json': record({ latencyMs: 301 }) }))).toBe('LATENCY_ABOVE_CEILING');
        expect(resolve({ 'r.json': record({ latencyMs: 300 }) }).state).toBe('MOUNTED');
    });

    it('holds the answer-quality floors (D-EV-12): a miss, or a figure not measured, refuses', () => {
        const edit = (fn: (c: ReturnType<typeof record>['cases'][number], kind: string) => void) => {
            const r = record();
            r.cases.forEach((c, i) => fn(c, SET.cases[i].kind));
            return r;
        };
        // Task answers that stopped answering the question.
        const irrelevant = resolve({ 'a.json': edit((c, kind) => void (kind === 'task' && (c.metrics.answerRelevancy = 0.5))) });
        expect(refusal(irrelevant)).toBe('ANSWER_QUALITY_BELOW_FLOOR');
        expect(irrelevant.state === 'UNMOUNTED' && irrelevant.detail).toContain('task answerRelevancy is 0.500');
        // One case that must decline, answered.
        let flipped = false;
        const answered = resolve({
            'a.json': edit((c, kind) => {
                if (kind === 'refusal' && !flipped) {
                    c.abstained = false;
                    flipped = true;
                }
            }),
        });
        expect(refusal(answered)).toBe('ANSWER_QUALITY_BELOW_FLOOR');
        // A metric the judge scored for no task answer is not measured, and never mounts.
        const unscored = resolve({ 'a.json': edit((c, kind) => void (kind === 'task' && ((c.metrics as Record<string, number | null>).contextRecall = null))) });
        expect(refusal(unscored)).toBe('ANSWER_QUALITY_NOT_MEASURED');
        // Faithfulness has no floor yet: a low figure does not close the gate.
        const unfaithful = resolve({ 'a.json': edit((c) => void (c.metrics.faithfulness = 0.1)) });
        expect(unfaithful.state).toBe('MOUNTED');
    });

    it('a run the budget stopped never opens the gate', () => {
        expect(refusal(resolve({ 'r.json': record({ status: 'BUDGET_EXHAUSTED' }) }))).toBe('BUDGET_EXHAUSTED');
    });

    it('a record over the Ragas share, or priced under another table, is refused by the record check', () => {
        expect(refusal(resolve({ 'r.json': record({ spendUsd: 10.01 }) }))).toBe('SPEND_OVER_SHARE');
        const reprice = record();
        reprice.judgeRevision.priceTableHash = `sha256:${'b'.repeat(64)}`;
        expect(refusal(resolve({ 'r.json': reprice }))).toBe('PRICE_TABLE_MISMATCH');
    });

    it('the newest record decides: a newer failure is not covered by an older pass', () => {
        const m = resolve({
            'old.json': record({ ranAt: '2026-11-15T01:00:00.000Z' }),
            'new.json': record({ ranAt: '2026-11-16T01:00:00.000Z', recallMiss: 2 }),
        });
        expect(refusal(m)).toBe('RECALL_BELOW_FLOOR');
    });

    it('a malformed record refuses rather than being skipped', () => {
        expect(refusal(resolve({ 'good.json': record(), 'bad.json': { ...record(), retrievalFloors: { recall: 1 } } }))).toBe(
            'MALFORMED_RECORD',
        );
        expect(refusal(resolve({ 'good.json': record(), 'broken.json': '{ not json' }))).toBe('RECORDS_UNREADABLE');
    });

    it('refuses a record whose set is not committed, and one answering a synthetic set', () => {
        const otherSet = { ...SET, version: 'other' };
        expect(refusal(resolve({ 'r.json': record() }, otherSet))).toBe('NO_SET');
        const synthetic = { ...SET, provenance: 'synthetic' };
        const r = { ...record(), setHash: ragSetHash(synthetic as RagEvaluationSet) };
        expect(refusal(resolve({ 'r.json': r }, synthetic))).toBe('SET_NOT_AUTHORED');
    });

    it.each<[string | null, string[]]>([
        // Measured over the policies alone.
        [null, ['PolicyVersion', 'FileRecord']],
        // Production's revision, measured on 2026-12-27 with the three newer sources.
        ['cross-encoder/mmarco-mMiniLMv2-L12-H384-v1', ['PolicyVersion', 'FileRecord', 'Control', 'QuestionnaireAnswerLibrary', 'KnowledgeNote']],
    ])('the committed records open exactly these sources (reranker %s)', (rerankModel, sources) => {
        // Found by the revision this build computes, so a source added since moved no revision.
        const m = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: REPO, parserRevision: 'docling-serve@1.38.2+stitch@1', rerankModel });
        expect(m.state === 'MOUNTED' && m.sources).toEqual(sources);
    });

    it('the repository as committed is readable by the gate: its records, sets and cost meter all parse', () => {
        // Whether the committed records open the gate is the records' business;
        // that the gate can READ them is this suite's. A record committed in a
        // shape the gate cannot place would otherwise close the tool silently.
        const m = resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: REPO });
        expect(['MALFORMED_RECORD', 'RECORDS_UNREADABLE', 'NO_SET', 'COST_METER_UNREADABLE']).not.toContain(refusal(m));
    });
});
