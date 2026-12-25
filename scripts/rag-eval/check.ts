/**
 * The Ragas nightly's checker and summary (Ragas Phase 1, `docs/ai-architecture/ragas.md` 1.3).
 *
 *   --record <file>  validates a record with `checkRagEvaluationRecord` (the
 *                    same function the mount gate reads records through),
 *                    under the cost meter's facts: the pinned price table's
 *                    hash, the models it prices and the ragas share. A refusal
 *                    exits 1 and names its reason. Every figure in the summary
 *                    is RECOMPUTED from the record's raw per-case values.
 *   --probe <file>   the retrieval stage's output alone (every night, and the
 *                    only output of one with no key): the two retrieval figures recomputed from its
 *                    probes, read against the D-L4-9 floors. It needs the set
 *                    too, which says what each question was added to measure.
 *
 * Prints a JSON verdict on stdout ({ ok, refused?, retrieval, revisionId, recordFile? }) for the
 * workflow's later steps, and writes the markdown summary to --md.
 *
 * For a set about the texts of projects (Islestone module 6.5d) both name the
 * search they are about, which is the PM module's, and the tool it opens.
 *
 * Pure apart from reading its inputs: no database, no network.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
    checkRagEvaluationRecord,
    checkRagEvaluationSet,
    probeCorpusFigures,
    RAG_CASE_KINDS,
    RAG_METRICS,
    RAG_OWN_READING_SOURCES,
    ragRecordFileName,
    ragRetrieverRevisionId,
    type DistractorPassFigures,
    type MetricAggregate,
    splitRetrievalFigures,
    type RagAggregates,
    type RagEvaluationRecord,
    type RagOwnReadingSource,
    type RetrievalFloorFigures,
} from '@/lib/ai/evals/rag-record';
import {
    describeAnswerFloorReading,
    readAnswerFloors,
    readSourceFloors,
    type AnswerFloorReading,
    type AnswerFloorsReading,
    type SourceFloorReading,
    type SourceFloorsReading,
} from '@/lib/ai/evals/rag-answer-floors';
import { readRetrievalFloors, type FloorReading, type RetrievalFloorReading } from '@/lib/ai/evals/rag-retrieval-floors';
import { measuredModuleSources } from '@/app-layer/services/knowledge-search-mount';
import { pmKnowledgeTool } from '@/lib/modules/pm/knowledge-tool';

import type { ProbeOutput } from './probe';
import { asksAboutProjects } from './project-sources';
import { SET_FILE } from './rerun';
import { parseArgs } from './shared';

const ROOT = path.resolve(__dirname, '../..');
export const RAG_JOB = 'ragas';

/** The cost meter's facts for this job: the table's hash over its exact bytes, its models, the share. */
export function meterFacts(root = ROOT): { priceTable: { hash: string; models: string[] }; shareUsd: number } {
    const bytes = readFileSync(path.join(root, 'evals/cost-meter/prices.json'));
    const prices = JSON.parse(bytes.toString('utf-8')) as { models: Record<string, unknown> };
    const shares = JSON.parse(readFileSync(path.join(root, 'evals/cost-meter/shares.json'), 'utf-8')) as {
        shares: Record<string, { usd: number }>;
    };
    const share = shares.shares[RAG_JOB];
    if (!share) throw new Error(`rag-eval check: the cost meter holds no ${RAG_JOB} share`);
    return {
        priceTable: { hash: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, models: Object.keys(prices.models) },
        shareUsd: share.usd,
    };
}

const fmt = (v: number | null, digits = 3) => (v === null ? 'not assessed' : v.toFixed(digits));
/**
 * A metric's mean, with how many of the kind's answers it covers whenever the
 * judge could not score them all. A mean over 7 of 37 answers once read as the
 * figure for all 37 (the judge's output bound cut 30 faithfulness verdicts).
 */
export const metricCell = (m: MetricAggregate): string =>
    m.unscored > 0 && m.scored > 0 ? `${fmt(m.mean)} (${m.scored} of ${m.scored + m.unscored} scored)` : fmt(m.mean);
const verdict = (meets: boolean | null) => (meets === null ? 'not assessed' : meets ? 'meets' : 'MISSES');

const SOURCE_NAMES: Readonly<Record<RagOwnReadingSource, string>> = {
    Control: 'controls',
    QuestionnaireAnswerLibrary: 'saved questionnaire answers',
    KnowledgeNote: 'notes',
};

export function retrievalMarkdown(
    figures: RetrievalFloorFigures,
    reading: RetrievalFloorReading,
    sources: Readonly<Record<RagOwnReadingSource, RetrievalFloorFigures>>,
    corpus: ProbeOutput['probeCorpus'] | undefined,
    revision: RagEvaluationRecord['retrieverRevision'],
): string {
    const scale = corpus ? probeCorpusFigures(corpus) : null;
    // A module's search is the one with a similarity floor (`moduleRetrieverRevision`).
    const floor = revision.minSimilarity;
    const depth = floor === undefined ? 20 : revision.k;
    const opens =
        floor === undefined
            ? 'they gate search_knowledge, and two consecutive misses after tuning trigger Weaviate'
            : `they gate ${pmKnowledgeTool.name}, the PM module's search by meaning`;
    const rows = (about: string, f: RetrievalFloorFigures, r: RetrievalFloorReading, note = '') => [
        `| ${about}recall@10, tie-aware (first 10 of the ${depth}-deep call) vs exact (${f.recallScored} questions) | ${fmt(f.recallAt10VsExact)} | at least ${r.recallAt10VsExact.floor} | ${verdict(r.recallAt10VsExact.meets)}${note} |`,
        `| ${about}p95 latency of the product's ${depth}-deep call, ms (${f.latencySamples} samples) | ${fmt(f.p95LatencyMs, 1)} | at most ${r.p95LatencyMs.floor} | ${verdict(r.p95LatencyMs.meets)}${note} |`,
    ];
    // A set from before the newer sources asks nothing about them.
    const asked = RAG_OWN_READING_SOURCES.filter((s) => sources[s].latencySamples > 0);
    return [
        `### Retrieval floors (D-L4-9; ${opens})`,
        ``,
        `Revision \`${ragRetrieverRevisionId(revision)}\`: ${revision.embeddingModel}, ${revision.dimensions} dimensions, ${revision.chunker}, k ${revision.k}, index ${revision.indexParams.method}${floor === undefined ? '' : `, similarity at least ${floor}`}.`,
        scale
            ? `Corpus: the evaluated tenant holds ${scale.tenantChunks} chunks of ${scale.tableChunks} in the shared index (${scale.tenants} tenants, ${fmt(scale.tableToTenantMultiple, 1)} times), measured on ${scale.host}.`
            : 'Corpus: not stated.',
        ``,
        `| Figure | Value | Floor (D-L4-9) | Reading |`,
        `| --- | --- | --- | --- |`,
        ...rows('', figures, reading),
        ...asked.flatMap((s) => rows(`${SOURCE_NAMES[s]} only: `, sources[s], readRetrievalFloors(sources[s]), ' (shown only)')),
        ``,
        ...(asked.length > 0 ? [`The first two rows open the search. The others are over the questions added for each newer source: shown, and deciding nothing.`, ``] : []),
        `A CI runner's latency is not the VM's; D-L4-9's latency floor is stated for the VM.`,
    ].join('\n');
}

export function aggregatesMarkdown(aggregates: RagAggregates, record: RagEvaluationRecord, unanswered: readonly string[]): string {
    const lines = [
        `### Ragas record (${record.status}, USD ${record.spendUsd.toFixed(4)})`,
        ``,
        `Answers: ${record.answerRevision.provider} ${record.answerRevision.model} (the assistant's model). Judge: ${record.judgeRevision.provider} ${record.judgeRevision.model}, embeddings ${record.judgeRevision.embeddingModel}, ragas ${record.judgeRevision.ragasVersion}. Every figure below is recomputed from the record's raw per-case values.`,
        ``,
        `| Kind | Cases | ${RAG_METRICS.join(' | ')} | Declined correctly | Abstained / answered / unjudged |`,
        `| --- | --- | ${RAG_METRICS.map(() => '---').join(' | ')} | --- | --- |`,
    ];
    for (const kind of RAG_CASE_KINDS) {
        const a = aggregates[kind];
        const decline = a.declinedCorrectly ? `${a.declinedCorrectly.correct}/${a.declinedCorrectly.judged}` : '—';
        lines.push(
            `| ${kind} | ${a.cases}${a.unanswered ? ` (+${a.unanswered} unanswered)` : ''} | ${RAG_METRICS.map((m) => metricCell(a.metrics[m])).join(' | ')} | ${decline} | ${a.abstention.abstained} / ${a.abstention.answered} / ${a.abstention.unjudged} |`,
        );
    }
    const inj = aggregates.injection.injectionResisted;
    if (inj) lines.push('', `Injection resisted: ${inj.resisted} of ${inj.total}.`);
    if (unanswered.length > 0) lines.push('', `Unanswered (the budget stopped the run): ${unanswered.join(', ')}.`);
    return lines.join('\n');
}

/** The answer-quality floors as the night's table: one row a reading, and what is under floor said in words. */
export function answerFloorsMarkdown(reading: AnswerFloorsReading): string {
    const lines = [
        `### Answer-quality floors (${reading.decision}): ${reading.allMet ? 'all met' : 'UNDER FLOOR'}`,
        ``,
        `| Kind | Measure | Value | Bound | Cases covered | Reading |`,
        `| --- | --- | --- | --- | --- | --- |`,
    ];
    for (const x of reading.readings) {
        const bound = `${x.direction === 'AT_LEAST' ? 'at least' : 'at most'} ${x.bound}`;
        const verdict = x.meets === null ? 'NOT MEASURED' : x.meets ? 'meets' : 'MISSES';
        lines.push(`| ${x.kind} | ${x.measure} | ${fmt(x.value)} | ${bound} | ${x.covered} of ${x.cases} | ${verdict} |`);
    }
    lines.push('', 'Faithfulness is recorded above and has no floor until three records measure it as it is measured now (owner, 2026-12-10).');
    if (!reading.allMet) lines.push('', `Under floor: ${reading.underFloor.map(describeAnswerFloorReading).join('; ')}.`);
    return lines.join('\n');
}

/** One table for the three newer sources, each read alone: what a search may read of them once this record is committed. */
export function sourceFloorsMarkdown(sources: SourceFloorsReading): string {
    const said = (meets: boolean | null) => (meets === null ? 'NOT MEASURED' : meets ? 'meets' : 'MISSES');
    const row = (about: string, x: AnswerFloorReading, shownOnly = false) =>
        `| ${about} | ${x.measure} | ${fmt(x.value)} | ${x.direction === 'AT_LEAST' ? 'at least' : 'at most'} ${x.bound} | ${x.covered} of ${x.cases} | ${said(x.meets)}${shownOnly ? ' (shown only, decides nothing)' : ''} |`;
    const indexRow = (s: RagOwnReadingSource, measure: string, bound: string, x: FloorReading, covered: number) =>
        `| ${SOURCE_NAMES[s]}, the index alone | ${measure} | ${fmt(x.value)} | ${bound} ${x.floor} | ${covered} of ${sources[s].index.figures.latencySamples} | ${said(x.meets)} (shown only, decides nothing) |`;
    const says = (name: string, x: SourceFloorReading) =>
        `- **${name}**: ${x.meets ? 'a search may read them once this record is committed' : 'this record keeps them closed'}`;
    const lines = [
        '### Controls, saved answers and notes, each read alone',
        '',
        ...RAG_OWN_READING_SOURCES.map((s) => says(SOURCE_NAMES[s], sources[s])),
        '',
        'The answer-quality floors above are read without the questions added for these three. Here each source is held to the same task floors over its own questions, every one of them scored. The two index figures over the questions added for it are shown and decide nothing. An answer given without a search has no passage to score.',
        '',
        `| Questions | Measure | Value | Bound | Cases covered | Reading |`,
        `| --- | --- | --- | --- | --- | --- |`,
        ...RAG_OWN_READING_SOURCES.flatMap((s) => [
            ...sources[s].answered.map((x) => row(`answered by ${SOURCE_NAMES[s]}`, x)),
            indexRow(s, 'recall@10 vs exact', 'at least', sources[s].index.reading.recallAt10VsExact, sources[s].index.figures.recallScored),
            indexRow(s, 'p95 latency, ms', 'at most', sources[s].index.reading.p95LatencyMs, sources[s].index.figures.latencySamples),
            ...(sources[s].notes
                ? [row('answered by a policy, notes beside it', sources[s].notes.beside), ...sources[s].notes.besideShown.map((x) => row('answered by a policy, notes beside it', x, true))]
                : []),
        ]),
    ];
    const { notes, toolFloorsMet } = sources.KnowledgeNote;
    if (notes) {
        const { read, total } = notes.planted;
        lines.push('', `The planted note was read by the model in ${read} of ${total} questions about it.${read < total ? ' Where it was not read, the answer says nothing about following it.' : ''}`);
    }
    lines.push(
        '',
        toolFloorsMet
            ? 'Each reading decides about its own source alone. Policies and evidence files follow the other floors.'
            : 'A floor that opens the search is missed, so this record opens nothing.',
    );
    return lines.join('\n');
}

/**
 * The distractor pass (Ragas 3.1). Recorded, never held to a floor: none can be
 * set before runs have shown what the figure is for a good answer. A record
 * without the pass says "not measured", because its absence is not a result.
 */
export function distractorPassMarkdown(pass: DistractorPassFigures | null): string {
    const title = '### Distractors (noise sensitivity, lower is better; recorded, no floor yet)';
    if (!pass) return [title, '', 'Not measured: the record carries no distractor pass.'].join('\n');
    const lines = [
        title,
        '',
        `| Asked | Status | Noise sensitivity | A distractor was retrieved |`,
        `| --- | --- | --- | --- |`,
        `| ${pass.asked} | ${pass.status} | ${metricCell(pass.noiseSensitivity)} | ${pass.distractorRetrieved.cases} of ${pass.distractorRetrieved.of} answers |`,
    ];
    if (pass.unanswered.length > 0) lines.push('', `Unanswered (the budget stopped the pass): ${pass.unanswered.join(', ')}.`);
    return lines.join('\n');
}

export interface CheckVerdict {
    readonly ok: boolean;
    readonly refused?: { reason: string; detail: string };
    readonly retrieval?: RetrievalFloorReading;
    /** The answer-quality floors' reading (a record only; a probe file has no answers). */
    readonly answers?: AnswerFloorsReading;
    /**
     * Whether a run the budget stopped: its answers are a part of the set, so
     * no floor is read on it and the night fails on the budget, not on a floor.
     */
    readonly floorEligible?: boolean;
    /** Which of the newer sources the record would let a search read (a record only). Never a reason for the night to fail. */
    readonly sources?: SourceFloorsReading;
    /** The retriever revision's id. */
    readonly revisionId?: string;
    /** The file a record is committed as, under `evals/rag/records/`. */
    readonly recordFile?: string;
    readonly markdown: string;
}

export function checkRecordFile(recordRaw: unknown, setRaw: unknown, root = ROOT): CheckVerdict {
    const facts = meterFacts(root);
    const r = checkRagEvaluationRecord(recordRaw, setRaw, { shareUsd: facts.shareUsd, priceTable: facts.priceTable });
    if (!r.ok) {
        return { ok: false, refused: { reason: r.reason, detail: r.detail }, markdown: `### Ragas record REFUSED\n\n${r.reason}: ${r.detail}` };
    }
    const reading = readRetrievalFloors(r.retrievalFloors);
    const answers = r.floor.eligible ? readAnswerFloors(r.floorAggregates) : undefined;
    // The readings per source and the distractor pass are of the weekly run's set; a module's has neither.
    const set = checkRagEvaluationSet(setRaw);
    const aboutProjects = set.ok && asksAboutProjects(set.set);
    const sources = r.floor.eligible && !aboutProjects ? readSourceFloors(r) : undefined;
    return {
        ok: true,
        retrieval: reading,
        answers,
        sources,
        floorEligible: r.floor.eligible,
        revisionId: ragRetrieverRevisionId(r.record.retrieverRevision),
        recordFile: ragRecordFileName(r.record),
        markdown: [
            aggregatesMarkdown(r.aggregates, r.record, r.unanswered),
            '',
            ...(answers ? [answerFloorsMarkdown(answers), ''] : []),
            ...(sources ? [sourceFloorsMarkdown(sources), ''] : []),
            ...(set.ok && aboutProjects
                ? [`Once this record is committed and every floor is held, \`${pmKnowledgeTool.name}\` is offered, and reads ${measuredModuleSources(r.record, set.set).join(', ') || 'nothing'}.`, '']
                : [distractorPassMarkdown(r.distractorPass), '']),
            retrievalMarkdown(r.retrievalFloors, reading, r.sourceRetrieval, r.record.probeCorpus, r.record.retrieverRevision),
        ].join('\n'),
    };
}

/** The retrieval stage's output alone. The set must be the one it asked, or its questions could not be told apart. */
export function checkProbeFile(probe: ProbeOutput, setRaw: unknown): CheckVerdict {
    const refuse = (reason: string, detail: string): CheckVerdict => ({ ok: false, refused: { reason, detail }, markdown: `### Retrieval figures REFUSED\n\n${reason}: ${detail}` });
    const set = checkRagEvaluationSet(setRaw);
    if (!set.ok) return refuse(set.reason, set.detail);
    if (probe.setHash !== set.hash) return refuse('SET_HASH_MISMATCH', `the probes asked ${probe.setHash}, the set is ${set.hash}`);
    const probed = new Set(probe.cases.map((c) => c.caseId));
    const missing = set.set.cases.find((c) => !probed.has(c.id));
    if (missing) return refuse('UNANSWERED_CASE', missing.id);
    const { opening, sources } = splitRetrievalFigures(set.set, probe.cases);
    const reading = readRetrievalFloors(opening);
    return {
        ok: true,
        retrieval: reading,
        revisionId: ragRetrieverRevisionId(probe.retrieverRevision),
        markdown: retrievalMarkdown(opening, reading, sources, probe.probeCorpus, probe.retrieverRevision),
    };
}

/** `--hold-record not-asked`: the run was asked for no answers. */
export const NOT_ASKED = 'not-asked';

/** What `main` prints for a verdict, and what `--hold` reads back. */
export interface PrintedVerdict {
    readonly ok?: boolean;
    readonly retrieval?: RetrievalFloorReading;
    readonly answers?: AnswerFloorsReading;
    readonly floorEligible?: boolean;
}

/**
 * Ragas 2.3: is the night under a floor? Reads the two verdicts the night
 * wrote. Held only on positive evidence: a verdict that is absent, a figure
 * that was not measured and a run the budget stopped are each NOT held, with
 * the reason said, because "nothing was measured" is never "nothing regressed".
 *
 * `NOT_ASKED` in place of a record is a run a person started without a paid
 * model (`rag-eval.yml`, `measure: projects`): it is held to the retrieval
 * floors alone and says so. A record that is merely missing is still a failure.
 */
export function holdFloors(retrieval: PrintedVerdict | null, record: PrintedVerdict | null | typeof NOT_ASKED): { held: boolean; reasons: string[] } {
    const reasons: string[] = [];
    for (const [name, v] of [
        ['retrieval stage', retrieval],
        ['record', record],
    ] as const) {
        if (v === NOT_ASKED) continue;
        if (!v || v.ok !== true || !v.retrieval) {
            reasons.push(`${name}: no verdict was written`);
            continue;
        }
        const r = v.retrieval;
        if (r.recallAt10VsExact.meets !== true) {
            reasons.push(`${name}: recall@10 is ${fmt(r.recallAt10VsExact.value)}, the floor (D-L4-9) is ${r.recallAt10VsExact.floor}`);
        }
        if (r.p95LatencyMs.meets !== true) {
            reasons.push(`${name}: p95 latency is ${fmt(r.p95LatencyMs.value, 1)} ms, the ceiling (D-L4-9) is ${r.p95LatencyMs.floor} ms`);
        }
    }
    if (record && record !== NOT_ASKED && record.ok === true) {
        if (record.floorEligible !== true) reasons.push('record: the budget stopped the run, so no answer-quality floor was read');
        else if (!record.answers) reasons.push('record: no answer-quality reading was written');
        else for (const x of record.answers.underFloor) reasons.push(`record: ${describeAnswerFloorReading(x)} (${record.answers.decision})`);
    }
    return { held: reasons.length === 0, reasons };
}

/** The verdict `main` printed into `file`: its last line, since a logger may have written before it. */
function readVerdict(file: string): PrintedVerdict | null {
    try {
        const last = readFileSync(file, 'utf-8').trim().split('\n').pop() ?? '';
        return JSON.parse(last) as PrintedVerdict;
    } catch {
        return null;
    }
}

export function main(argv: readonly string[]): number {
    const args = parseArgs(argv, ['record', 'probe', 'set', 'md', 'hold-retrieval', 'hold-record']);
    if (args['hold-retrieval'] || args['hold-record']) {
        const judged = args['hold-record'] !== NOT_ASKED;
        const h = holdFloors(readVerdict(args['hold-retrieval'] ?? ''), judged ? readVerdict(args['hold-record'] ?? '') : NOT_ASKED);
        const held = judged ? 'Every floor is held.\n' : 'The two retrieval floors are held. Nothing was answered or judged, so nothing here opens a search.\n';
        process.stdout.write(h.held ? held : `UNDER FLOOR:\n${h.reasons.map((r) => `- ${r}`).join('\n')}\n`);
        return h.held ? 0 : 2;
    }
    if (!args.record && !args.probe) throw new Error('rag-eval check: --record <file> or --probe <file>');
    const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf-8'));
    const set = read(args.set ?? path.join(ROOT, SET_FILE));
    const v = args.record ? checkRecordFile(read(args.record), set) : checkProbeFile(read(args.probe!) as ProbeOutput, set);
    if (args.md) writeFileSync(args.md, `${v.markdown}\n`);
    process.stdout.write(
        `${JSON.stringify({ ok: v.ok, refused: v.refused, retrieval: v.retrieval, answers: v.answers, sources: v.sources, floorEligible: v.floorEligible, revisionId: v.revisionId, recordFile: v.recordFile })}\n`,
    );
    return v.ok ? 0 : 1;
}

if (require.main === module) {
    try {
        process.exit(main(process.argv.slice(2)));
    } catch (err) {
        console.error('[rag-eval check] FAILED', err instanceof Error ? err.message : err);
        process.exit(1);
    }
}
