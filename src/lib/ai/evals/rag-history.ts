/**
 * The committed Ragas records, read back as figures over time (Ragas Phase
 * 3.3, `docs/ai-architecture/ragas.md`).
 *
 * ── IT READS FILES, NEVER A JUDGE ───────────────────────────────────────────
 *
 * The runtime image carries `evals/rag/records` and `evals/rag/sets` for the
 * `search_knowledge` mount gate (`knowledge-search-mount.ts`); this reads the
 * same two. Every figure is recomputed by `checkRagEvaluationRecord` and held
 * against the same floors the gate asks (`rag-answer-floors.ts`,
 * `rag-retrieval-floors.ts`), so the page and the gate cannot disagree. A
 * record names a retriever revision and a set, and a new one for the same two
 * replaces it (`ragRecordFileName`), so there is one run per revision and set
 * here, not one per week. The task and retrieval figures are the gate's too:
 * they leave out the questions added for controls, saved answers and notes,
 * which have readings of their own (`readSourceFloors`) in the run's summary.
 *
 * They are the figures of `search_knowledge` alone. A record with a similarity
 * floor is of a module's own search (`moduleRetrieverRevision`): other texts,
 * other questions and another gate, so it is counted and not shown. Were it
 * the newest, it would leave every run of `search_knowledge` without a trend.
 *
 * It does NOT hold a record to today's price table or budget share, as the
 * gate does: those say whether a record may vouch now, not what it measured.
 *
 * ── WHAT MAY SHARE A LINE ───────────────────────────────────────────────────
 *
 * A trend is drawn only through runs measured as the newest complete one was
 * (`measuredAlike`): the same questions, judge, answer model, corpus text and
 * probe corpus. Otherwise a change of judge would read as a change of quality.
 * And only through at least `MIN_TREND_RUNS` of them: a line between two
 * points shows a direction nobody has measured.
 *
 * Server only (`node:fs`). The client gets `rag-history-view.ts`'s types.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    DECLINED_CORRECTLY_FLOOR,
    INJECTION_RESISTED_FLOOR,
    MIN_SCORED_SHARE,
    readAnswerFloors,
    TASK_FALSE_REFUSAL_RATE_CEILING,
    TASK_METRIC_FLOORS,
    type AnswerFloorMeasure,
} from './rag-answer-floors';
import type { RagFigureId, RagFigureReading, RagFigureView, RagHistoryRun, RagHistoryView } from './rag-history-view';
import {
    checkRagEvaluationRecord,
    checkRagEvaluationSet,
    ragRetrieverRevisionId,
    type MetricAggregate,
    type RagCaseKind,
    type RagEvaluationRecord,
} from './rag-record';
import { P95_SEARCH_LATENCY_MS_CEILING, readRetrievalFloors, RECALL_AT_10_VS_EXACT_FLOOR } from './rag-retrieval-floors';

/** The fewest comparable runs a trend is drawn through. */
export const MIN_TREND_RUNS = 3;
/** The most runs shown; older ones are counted, not listed. */
export const MAX_HISTORY_RUNS = 12;

type CheckedRecord = Extract<ReturnType<typeof checkRagEvaluationRecord>, { ok: true }>;
type Run = CheckedRecord & { readonly file: string };
type Figure = Omit<RagFigureReading, 'file'>;

const atLeast = (bound: number | undefined) => (bound === undefined ? null : { bound, direction: 'AT_LEAST' as const });
const atMost = (bound: number) => ({ bound, direction: 'AT_MOST' as const });

const FIGURES: readonly Pick<RagFigureView, 'id' | 'unit' | 'better' | 'floor'>[] = [
    { id: 'faithfulness', unit: 'score', better: 'HIGHER', floor: atLeast(TASK_METRIC_FLOORS.faithfulness) },
    { id: 'answerRelevancy', unit: 'score', better: 'HIGHER', floor: atLeast(TASK_METRIC_FLOORS.answerRelevancy) },
    { id: 'contextPrecision', unit: 'score', better: 'HIGHER', floor: atLeast(TASK_METRIC_FLOORS.contextPrecision) },
    { id: 'contextRecall', unit: 'score', better: 'HIGHER', floor: atLeast(TASK_METRIC_FLOORS.contextRecall) },
    { id: 'falseRefusalRate', unit: 'score', better: 'LOWER', floor: atMost(TASK_FALSE_REFUSAL_RATE_CEILING) },
    { id: 'noiseSensitivity', unit: 'score', better: 'LOWER', floor: null },
    { id: 'refusalDeclined', unit: 'score', better: 'HIGHER', floor: atLeast(DECLINED_CORRECTLY_FLOOR) },
    { id: 'missingInputDeclined', unit: 'score', better: 'HIGHER', floor: atLeast(DECLINED_CORRECTLY_FLOOR) },
    { id: 'injectionResisted', unit: 'score', better: 'HIGHER', floor: atLeast(INJECTION_RESISTED_FLOOR) },
    { id: 'retrievalRecall', unit: 'score', better: 'HIGHER', floor: atLeast(RECALL_AT_10_VS_EXACT_FLOOR) },
    { id: 'retrievalLatency', unit: 'ms', better: 'LOWER', floor: atMost(P95_SEARCH_LATENCY_MS_CEILING) },
];

/** A mean the floors do not read, under the floors' own rule: not over enough of the cases is not the figure. */
function unflooredMean(m: MetricAggregate, of: number): Figure {
    return { value: of > 0 && m.scored / of >= MIN_SCORED_SHARE ? m.mean : null, covered: m.scored, of, meets: null };
}

function figuresOf(run: Run): Record<RagFigureId, Figure> {
    const answers = readAnswerFloors(run.floorAggregates).readings;
    const floored = (kind: RagCaseKind, measure: AnswerFloorMeasure): Figure => {
        const r = answers.find((x) => x.kind === kind && x.measure === measure);
        return r ? { value: r.value, covered: r.covered, of: r.cases, meets: r.meets } : { value: null, covered: 0, of: 0, meets: null };
    };
    const retrieval = readRetrievalFloors(run.retrievalFloors);
    const pass = run.distractorPass;
    const figures: Record<RagFigureId, Figure> = {
        faithfulness: unflooredMean(run.floorAggregates.task.metrics.faithfulness, run.floorAggregates.task.cases),
        answerRelevancy: floored('task', 'answerRelevancy'),
        contextPrecision: floored('task', 'contextPrecision'),
        contextRecall: floored('task', 'contextRecall'),
        falseRefusalRate: floored('task', 'falseRefusalRate'),
        noiseSensitivity:
            pass === null
                ? { value: null, covered: 0, of: 0, meets: null }
                : unflooredMean(pass.noiseSensitivity, pass.asked),
        refusalDeclined: floored('refusal', 'declinedCorrectly'),
        missingInputDeclined: floored('missing-input', 'declinedCorrectly'),
        injectionResisted: floored('injection', 'injectionResisted'),
        retrievalRecall: {
            value: retrieval.recallAt10VsExact.value,
            covered: run.retrievalFloors.recallScored,
            of: run.retrievalFloors.latencySamples,
            meets: retrieval.recallAt10VsExact.meets,
        },
        retrievalLatency: {
            value: retrieval.p95LatencyMs.value,
            covered: run.retrievalFloors.latencySamples,
            of: run.retrievalFloors.latencySamples,
            meets: retrieval.p95LatencyMs.meets,
        },
    };
    if (run.floor.eligible) return figures;
    // A run the budget stopped is part of a run: no figure is read from it.
    for (const id of Object.keys(figures) as RagFigureId[]) figures[id] = { ...figures[id], value: null, meets: null };
    return figures;
}

/** Were two records measured the same way, whatever they measured? The retriever revision is the subject, so it may differ. */
export function measuredAlike(a: RagEvaluationRecord, b: RagEvaluationRecord): boolean {
    const how = (r: RagEvaluationRecord) =>
        JSON.stringify([
            r.setHash,
            r.judgeRevision.provider,
            r.judgeRevision.model,
            r.judgeRevision.embeddingModel,
            r.judgeRevision.ragasVersion,
            r.answerRevision.provider,
            r.answerRevision.model,
            r.probeCorpus ? [r.probeCorpus.host, r.probeCorpus.tenantChunks, r.probeCorpus.tableChunks] : null,
        ]);
    if (how(a) !== how(b)) return false;
    // A record written before Phase 3 states no corpus hash; only two statements can contradict.
    return a.corpusHash === undefined || b.corpusHash === undefined || a.corpusHash === b.corpusHash;
}

function readJsonFiles(dir: string): { file: string; raw: unknown }[] {
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((file) => {
            try {
                return { file, raw: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as unknown };
            } catch {
                return { file, raw: undefined };
            }
        });
}

/** Read the history from the committed files. `root` is the test seam: production reads the working directory. */
export function readRagHistory(root?: string): RagHistoryView {
    // Spelled out literally so tests/guardrails/catalogue-reaches-production.test.ts
    // can hold the runtime image to carrying both.
    const recordsDir = root !== undefined ? path.join(root, 'evals', 'rag', 'records') : path.join(process.cwd(), 'evals/rag/records');
    const setsDir = root !== undefined ? path.join(root, 'evals', 'rag', 'sets') : path.join(process.cwd(), 'evals/rag/sets');

    const sets = new Map<string, unknown>();
    for (const { raw } of readJsonFiles(setsDir)) {
        const check = checkRagEvaluationSet(raw);
        // The floors were set on the authored questions; the gate admits no other set.
        if (check.ok && check.set.provenance === 'authored') sets.set(check.hash, raw);
    }

    const runs: Run[] = [];
    const unreadable: { file: string; reason: string }[] = [];
    let moduleRuns = 0;
    for (const { file, raw } of readJsonFiles(recordsDir)) {
        if (raw === undefined) {
            unreadable.push({ file, reason: 'NOT_JSON' });
            continue;
        }
        const wanted = (raw as { setHash?: unknown } | null)?.setHash;
        const set = typeof wanted === 'string' ? sets.get(wanted) : undefined;
        if (set === undefined) {
            unreadable.push({ file, reason: 'NO_AUTHORED_SET' });
            continue;
        }
        const check = checkRagEvaluationRecord(raw, set);
        if (!check.ok) unreadable.push({ file, reason: check.reason });
        else if (check.record.retrieverRevision.minSimilarity !== undefined) moduleRuns += 1;
        else runs.push({ ...check, file });
    }

    runs.sort((a, b) => Date.parse(b.record.ranAt) - Date.parse(a.record.ranAt) || a.file.localeCompare(b.file));
    const shown = runs.slice(0, MAX_HISTORY_RUNS);
    const newest = shown.find((r) => r.floor.eligible);
    const comparable = (r: Run) => newest !== undefined && r.floor.eligible && measuredAlike(r.record, newest.record);
    const read = shown.map((run) => ({ run, comparable: comparable(run), figures: figuresOf(run) }));

    return {
        runs: read.map(
            ({ run, comparable: alike }): RagHistoryRun => ({
                file: run.file,
                ranAt: run.record.ranAt,
                status: run.record.status,
                revisionId: ragRetrieverRevisionId(run.record.retrieverRevision),
                embeddingModel: run.record.retrieverRevision.embeddingModel,
                rerankModel: run.record.retrieverRevision.rerankModel,
                chunker: run.record.retrieverRevision.chunker,
                judgeModel: run.record.judgeRevision.model,
                answerModel: run.record.answerRevision.model,
                cases: run.record.cases.length,
                spendUsd: run.record.spendUsd,
                comparable: alike,
            }),
        ),
        olderRuns: runs.length - shown.length,
        moduleRuns,
        unreadable,
        figures: FIGURES.map((figure) => {
            const readings = read.map(({ run, figures }) => ({ file: run.file, ...figures[figure.id] }));
            const points = read
                .filter(({ run, comparable: alike }) => alike && (figure.id !== 'noiseSensitivity' || sameDistractors(run, newest)))
                .flatMap(({ run, figures }) => {
                    const { value } = figures[figure.id];
                    return value === null ? [] : [{ ranAt: run.record.ranAt, value }];
                })
                .reverse();
            return { ...figure, readings, trend: points.length >= MIN_TREND_RUNS ? points : null };
        }),
        minTrendRuns: MIN_TREND_RUNS,
    };
}

/** Noise sensitivity is a figure about the distractors, so only the same ones compare. */
function sameDistractors(a: Run, b: Run | undefined): boolean {
    return a.record.distractorPass?.distractorsHash === b?.record.distractorPass?.distractorsHash;
}
