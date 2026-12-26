/**
 * THE RAGAS FIGURES OVER TIME, read from the committed records (Ragas 3.3,
 * docs/ai-architecture/ragas.md; `src/lib/ai/evals/rag-history.ts`).
 *
 *   1. The committed records: every file is accounted for, and a figure is the
 *      one the floors the mount gate asks read from that record.
 *   2. A trend needs `MIN_TREND_RUNS` complete runs measured alike. Fewer, or
 *      runs with another judge, set, answer model, probe corpus or corpus text,
 *      leave the values and draw nothing.
 *   3. What was not measured is `null`, never 0 and never a pass: a run the
 *      budget stopped, a figure an old record does not carry.
 *   4. Nothing is dropped in silence: no record is an empty list the page
 *      alerts on, and a record that cannot be read is named with its reason.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { readAnswerFloors } from '@/lib/ai/evals/rag-answer-floors';
import { MAX_HISTORY_RUNS, MIN_TREND_RUNS, readRagHistory } from '@/lib/ai/evals/rag-history';
import type { RagFigureId, RagHistoryView } from '@/lib/ai/evals/rag-history-view';
import { checkRagEvaluationRecord, checkRagEvaluationSet, ragSetHash, type RagEvaluationRecord } from '@/lib/ai/evals/rag-record';
import { readRetrievalFloors } from '@/lib/ai/evals/rag-retrieval-floors';
import { REPO_ROOT } from '../helpers/repo-files';

const json = (rel: string) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

const MINI_SET = json('evals/rag/fixtures/mini-set.json');
type Raw = RagEvaluationRecord;
/** The harness's own golden record of the four-question set, distractor pass included. */
const mini = (): Raw => json('evals/rag/fixtures/mini-record-with-pass.golden.json');

/** A run on that day, with faithfulness and noise sensitivity set to values a reader can tell apart. */
function ranOn(day: string, faithfulness: number, change: (r: Raw) => Raw = (r) => r): Raw {
    const r = mini();
    const cases = r.cases.map((c) => (c.caseId === 'am-mfa-factors' ? { ...c, metrics: { ...c.metrics, faithfulness } } : c));
    return change({ ...r, ranAt: `${day}T06:00:00.000Z`, cases });
}

const roots: string[] = [];
function history(records: Record<string, unknown>, sets: unknown[] = [MINI_SET]): RagHistoryView {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-history-'));
    roots.push(root);
    for (const d of ['records', 'sets']) fs.mkdirSync(path.join(root, 'evals/rag', d), { recursive: true });
    sets.forEach((set, i) => fs.writeFileSync(path.join(root, 'evals/rag/sets', `set-${i}.json`), JSON.stringify(set)));
    for (const [file, body] of Object.entries(records)) {
        fs.writeFileSync(path.join(root, 'evals/rag/records', file), typeof body === 'string' ? body : JSON.stringify(body));
    }
    return readRagHistory(root);
}
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const figure = (view: RagHistoryView, id: RagFigureId) => {
    const found = view.figures.find((f) => f.id === id);
    if (!found) throw new Error(`no figure ${id}`);
    return found;
};
const values = (view: RagHistoryView, id: RagFigureId) => figure(view, id).readings.map((r) => r.value);

describe('1. the committed records', () => {
    const dir = path.join(REPO_ROOT, 'evals/rag/records');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const view = readRagHistory();

    it('accounts for every record, newest first', () => {
        expect(files.length).toBeGreaterThan(0);
        expect(view.runs.length + view.olderRuns + view.moduleRuns + view.unreadable.length).toBe(files.length);
        expect(view.runs.length).toBeGreaterThan(0);
        const times = view.runs.map((r) => Date.parse(r.ranAt));
        expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('shows the figures the floors read, for every run', () => {
        const sets = new Map(
            fs
                .readdirSync(path.join(REPO_ROOT, 'evals/rag/sets'))
                .filter((f) => f.endsWith('.json'))
                .map((f) => {
                    const raw = json(`evals/rag/sets/${f}`);
                    const check = checkRagEvaluationSet(raw);
                    return [check.ok ? check.hash : f, raw] as const;
                }),
        );
        for (const run of view.runs.filter((r) => r.status === 'COMPLETE')) {
            const raw = json(`evals/rag/records/${run.file}`);
            const check = checkRagEvaluationRecord(raw, sets.get(raw.setHash));
            if (!check.ok) throw new Error(check.reason);
            const at = (id: RagFigureId) => {
                const r = figure(view, id).readings.find((x) => x.file === run.file)!;
                return [r.value, r.meets];
            };
            const answers = readAnswerFloors(check.floorAggregates).readings;
            const floor = (kind: string, measure: string) => {
                const r = answers.find((x) => x.kind === kind && x.measure === measure)!;
                return [r.value, r.meets];
            };
            expect(at('answerRelevancy')).toEqual(floor('task', 'answerRelevancy'));
            expect(at('falseRefusalRate')).toEqual(floor('task', 'falseRefusalRate'));
            expect(at('refusalDeclined')).toEqual(floor('refusal', 'declinedCorrectly'));
            expect(at('missingInputDeclined')).toEqual(floor('missing-input', 'declinedCorrectly'));
            expect(at('injectionResisted')).toEqual(floor('injection', 'injectionResisted'));
            const { recallAt10VsExact, p95LatencyMs } = readRetrievalFloors(check.retrievalFloors);
            expect(at('retrievalRecall')).toEqual([recallAt10VsExact.value, recallAt10VsExact.meets]);
            expect(at('retrievalLatency')).toEqual([p95LatencyMs.value, p95LatencyMs.meets]);
        }
    });

    it('draws a trend for a figure only where enough comparable runs measured it', () => {
        const comparable = new Set(view.runs.filter((r) => r.comparable).map((r) => r.file));
        for (const f of view.figures) {
            const measured = f.readings.filter((r) => comparable.has(r.file) && r.value !== null).length;
            if (measured < MIN_TREND_RUNS) expect(f.trend).toBeNull();
            // Noise sensitivity additionally needs the same distractors, so fewer may be drawn.
            else if (f.id !== 'noiseSensitivity') expect(f.trend).toHaveLength(measured);
        }
    });
});

describe('2. a trend needs runs measured alike', () => {
    const three = {
        'a.json': ranOn('2026-12-01', 0.5),
        'b.json': ranOn('2026-12-08', 0.75),
        'c.json': ranOn('2026-12-15', 1),
    };

    it('two runs give two values and no trend, for any figure', () => {
        const view = history({ 'a.json': three['a.json'], 'b.json': three['b.json'] });
        expect(values(view, 'faithfulness')).toEqual([0.75, 0.5]);
        expect(view.figures.map((f) => f.trend)).toEqual(view.figures.map(() => null));
        expect(view.minTrendRuns).toBe(3);
    });

    it('three give the readings newest first and the trend oldest first', () => {
        const view = history(three);
        expect(view.runs.map((r) => r.file)).toEqual(['c.json', 'b.json', 'a.json']);
        expect(values(view, 'faithfulness')).toEqual([1, 0.75, 0.5]);
        expect(figure(view, 'faithfulness').trend).toEqual([
            { ranAt: '2026-12-01T06:00:00.000Z', value: 0.5 },
            { ranAt: '2026-12-08T06:00:00.000Z', value: 0.75 },
            { ranAt: '2026-12-15T06:00:00.000Z', value: 1 },
        ]);
        expect(figure(view, 'noiseSensitivity').trend).toHaveLength(3);
    });

    it('another retriever revision is what the trend compares, so it stays in it', () => {
        const view = history({
            ...three,
            'a.json': ranOn('2026-12-01', 0.5, (r) => ({ ...r, retrieverRevision: { ...r.retrieverRevision, rerankModel: 'another/reranker' } })),
        });
        expect(figure(view, 'faithfulness').trend).toHaveLength(3);
        expect(view.runs[2].rerankModel).toBe('another/reranker');
    });

    const otherHash = `sha256:${'0'.repeat(64)}`;
    it.each<[string, (r: Raw) => Raw]>([
        ['another judge', (r) => ({ ...r, judgeRevision: { ...r.judgeRevision, model: 'another-judge' } })],
        ['another judge library', (r) => ({ ...r, judgeRevision: { ...r.judgeRevision, ragasVersion: '9.9.9' } })],
        ['another answer model', (r) => ({ ...r, answerRevision: { ...r.answerRevision, model: 'another-model' } })],
        ['another corpus text', (r) => ({ ...r, corpusHash: otherHash })],
        ['another probe corpus', (r) => ({ ...r, probeCorpus: { ...r.probeCorpus!, tenantChunks: 6000 } })],
    ])('a run with %s keeps its values and leaves the trend', (_what, change) => {
        const view = history({ ...three, 'a.json': ranOn('2026-12-01', 0.5, change) });
        expect(view.runs.map((r) => r.comparable)).toEqual([true, true, false]);
        expect(values(view, 'faithfulness')).toEqual([1, 0.75, 0.5]);
        expect(figure(view, 'faithfulness').trend).toBeNull();
    });

    it('a run on another set leaves the trend', () => {
        const otherSet = structuredClone(MINI_SET);
        otherSet.cases[0].question = 'Is a second factor required to sign in?';
        const check = checkRagEvaluationSet(otherSet);
        if (!check.ok) throw new Error(check.detail);
        expect(ragSetHash(check.set)).toBe(check.hash);
        const view = history({ ...three, 'a.json': ranOn('2026-12-01', 0.5, (r) => ({ ...r, setHash: check.hash })) }, [MINI_SET, otherSet]);
        expect(view.unreadable).toEqual([]);
        expect(view.runs.map((r) => r.comparable)).toEqual([true, true, false]);
        expect(figure(view, 'faithfulness').trend).toBeNull();
    });

    it('a record from before the corpus hash was stated still compares: it contradicts nothing', () => {
        const view = history({
            ...three,
            'a.json': ranOn('2026-12-01', 0.5, ({ corpusHash: _corpus, distractorPass: _pass, ...r }) => r),
        });
        expect(figure(view, 'faithfulness').trend).toHaveLength(3);
        // It has no distractor pass, so noise sensitivity has two measurements and no line.
        expect(values(view, 'noiseSensitivity')).toEqual([0.333333, 0.333333, null]);
        expect(figure(view, 'noiseSensitivity').trend).toBeNull();
    });

    it('noise sensitivity compares only runs asked beside the same distractors', () => {
        const view = history({
            ...three,
            'a.json': ranOn('2026-12-01', 0.5, (r) => ({ ...r, distractorPass: { ...r.distractorPass!, distractorsHash: otherHash } })),
        });
        expect(figure(view, 'faithfulness').trend).toHaveLength(3);
        expect(figure(view, 'noiseSensitivity').trend).toBeNull();
    });
});

describe('3. what was not measured is not a figure', () => {
    it('a run the budget stopped shows no value, no verdict, and is in no trend', () => {
        const view = history({
            'a.json': ranOn('2026-12-01', 0.5),
            'b.json': ranOn('2026-12-08', 0.75),
            'c.json': ranOn('2026-12-15', 1, (r) => ({ ...r, status: 'BUDGET_EXHAUSTED' })),
        });
        expect(view.runs.map((r) => [r.status, r.comparable])).toEqual([
            ['BUDGET_EXHAUSTED', false],
            ['COMPLETE', true],
            ['COMPLETE', true],
        ]);
        for (const f of view.figures) {
            expect(f.readings[0]).toMatchObject({ file: 'c.json', value: null, meets: null });
            expect(f.trend).toBeNull();
        }
        expect(values(view, 'faithfulness')).toEqual([null, 0.75, 0.5]);
    });

    it('a figure scored for too few of the questions is not the figure, and says how many it covered', () => {
        const view = history({ 'a.json': ranOn('2026-12-01', 0.5, (r) => ({
            ...r,
            cases: r.cases.map((c) => ({ ...c, metrics: { ...c.metrics, faithfulness: null } })),
        })) });
        expect(figure(view, 'faithfulness').readings).toEqual([{ file: 'a.json', value: null, covered: 0, of: 1, meets: null }]);
    });

    it('faithfulness and noise sensitivity are held against nothing: no floor, no verdict', () => {
        const view = history({ 'a.json': ranOn('2026-12-01', 0) });
        for (const id of ['faithfulness', 'noiseSensitivity'] as const) {
            expect(figure(view, id).floor).toBeNull();
            expect(figure(view, id).readings[0].meets).toBeNull();
        }
        expect(view.figures.filter((f) => f.floor === null).map((f) => f.id)).toEqual(['faithfulness', 'noiseSensitivity']);
    });
});

describe('4. nothing is dropped in silence', () => {
    it('no record, or no directory, is an empty history', () => {
        expect(history({}).runs).toEqual([]);
        expect(readRagHistory(path.join(os.tmpdir(), 'rag-history-that-is-not-there')).runs).toEqual([]);
    });

    it('names a record it could not read, and why, beside the ones it could', () => {
        const view = history(
            {
                'broken.json': '{"setHash":',
                'elsewhere.json': ranOn('2026-12-01', 0.5, (r) => ({ ...r, setHash: `sha256:${'1'.repeat(64)}` })),
                'good.json': ranOn('2026-12-08', 0.75),
                'short.json': ranOn('2026-12-15', 1, (r) => ({ ...r, cases: r.cases.slice(1) })),
            },
        );
        expect(view.unreadable).toEqual([
            { file: 'broken.json', reason: 'NOT_JSON' },
            { file: 'elsewhere.json', reason: 'NO_AUTHORED_SET' },
            { file: 'short.json', reason: 'UNANSWERED_CASE' },
        ]);
        expect(view.runs.map((r) => r.file)).toEqual(['good.json']);
    });

    it('counts a run of a module’s own search and lets it change nothing of the others', () => {
        const three = { 'a.json': ranOn('2026-12-01', 0.5), 'b.json': ranOn('2026-12-08', 0.6), 'c.json': ranOn('2026-12-15', 0.7) };
        const ofModule = ranOn('2026-12-22', 0.1, (r) => ({ ...r, corpusHash: `sha256:${'a'.repeat(64)}`, retrieverRevision: { ...r.retrieverRevision, chunker: 'pm:x@1', minSimilarity: 0.5 } }));
        const view = history({ ...three, 'd.json': ofModule });
        expect(view.moduleRuns).toBe(1);
        const { moduleRuns: _counted, ...figures } = view;
        const { moduleRuns: none, ...without } = history(three);
        expect(none).toBe(0);
        expect(figures).toEqual(without);
        expect(figure(view, 'faithfulness').trend).toHaveLength(3);
    });

    it('lists the newest runs and counts the rest', () => {
        const view = history(
            Object.fromEntries(
                Array.from({ length: MAX_HISTORY_RUNS + 2 }, (_, i) => {
                    const day = String(i + 1).padStart(2, '0');
                    return [`${day}.json`, ranOn(`2026-12-${day}`, 0.5)];
                }),
            ),
        );
        expect(view.runs).toHaveLength(MAX_HISTORY_RUNS);
        expect(view.olderRuns).toBe(2);
        expect(view.runs[0].file).toBe('14.json');
        expect(figure(view, 'faithfulness').trend).toHaveLength(MAX_HISTORY_RUNS);
    });
});
