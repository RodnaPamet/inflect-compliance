/**
 * WHETHER `search_knowledge` IS OFFERED — the mount gate (vector store Phase
 * 3.5, `docs/ai-architecture/weaviate.md`; G11 of the master roadmap: no
 * record, no tool).
 *
 * The same shape as the skills mount gate (`flue/skills/mount-gate.ts`) and the
 * PII detector's (`src/lib/ai/pii/mount.ts`), and it consumes the RAG
 * evaluation record format Ragas Phase 0 defined (`src/lib/ai/evals/rag-record.ts`)
 * — it defines no format of its own. Three answers:
 *
 *   ABSENT     the vector store is off (`VECTOR_STORE_BACKEND` is not
 *              `pgvector`) or no embedding route is configured. Nothing is
 *              offered and nothing is read (G9).
 *   UNMOUNTED  both are on, and no committed record vouches for the retriever
 *              revision this deployment would run — none for this revision,
 *              one that does not answer the committed authored set, one the
 *              recompute refuses, one a budget stopped, or one whose recomputed
 *              retrieval figures miss a D-L4-9 floor. The tool is absent from
 *              every catalogue, and a run that would have been offered it
 *              records the omission (`RETRIEVER_NOT_EVALUATED`).
 *   MOUNTED    the newest record for this revision passes.
 *
 * ── WHICH RECORD DECIDES ────────────────────────────────────────────────────
 *
 * Records are read from `evals/rag/records/*.json`, the set they answer from
 * `evals/rag/sets/*.json` (an AUTHORED set, by its content hash: a synthetic
 * set is a supplement and never opens the gate), and the cost meter's facts
 * from `evals/cost-meter/`, all relative to the working directory, so the
 * runtime image carries all three (`Dockerfile`;
 * `tests/guardrails/catalogue-reaches-production.test.ts` holds it). A record
 * is this deployment's when its `retrieverRevision` has the same key as
 * `knowledgeRetrieverRevision(route)`; file names mean nothing. The NEWEST by
 * `ranAt` decides, passing or not — an older pass never stands in for a newer
 * failure — and every record is schema-checked before any is ordered, because
 * a malformed one cannot be placed in time and so cannot be ruled out.
 *
 * ── THE FLOORS ARE D-L4-9'S, DECIDED ────────────────────────────────────────
 *
 * recall@10 at least 0.95 of an exact scan, and p95 latency at most 300 ms at
 * k = 10. D-L4-9 (owner, 2026-11-12) adopted them as the trigger for the
 * vector store's Phase 4 (Weaviate); the owner decided on 2026-11-16 that the
 * SAME values also decide whether `search_knowledge` is offered. They live in
 * ONE place, `src/lib/ai/evals/rag-retrieval-floors.ts`, which the Ragas
 * nightly reads its figures against too, and this gate asks
 * `readRetrievalFloors` rather than comparing on its own, so the nightly's
 * verdict and the gate's cannot disagree. Until Ragas Phase 2 defines
 * answer-quality floors (`evals/rag/floors.json`), the retrieval floors are
 * the only ones the gate checks; Phase 2's join it then.
 *
 * ── WHICH SOURCES IT OPENS ──────────────────────────────────────────────────
 *
 * A passing record opens the gate for the sources IT measured and no others
 * (`measuredSources`; vector store Phase 2.5). A source is measured when the
 * record says the corpus it searched held it (`corpusSources`) and the set it
 * answers asks about it. So a source added to the index is indexed at once and
 * searched by nobody until a run has measured the search with it in, and the
 * record that is already committed keeps the sources it was measured with.
 * Controls, saved questionnaire answers and notes are each held to a reading of
 * their own as well (`readSourceFloors`), against the same answer floors over
 * their own questions, and the floors that open the tool are read without those:
 * a record in which one of them is weak opens the other sources and leaves that
 * one closed. The sources are not part
 * of the revision key: a new source changes no vector already
 * stored, so it must not close the gate on the sources that passed.
 *
 * Both figures are RECOMPUTED by `checkRagEvaluationRecord` from each case's
 * raw probe; a `null` figure (nothing to compute it over) never passes.
 *
 * ── A MODULE'S TOOL HAS THE SAME GATE ───────────────────────────────────────
 *
 * A module's search by meaning is offered to agents and to the assistant on the
 * same terms (`resolveModuleKnowledgeMount`; PM's `pm_find_related`, Islestone
 * 6.5d): the newest record of ITS revision, an authored set, these floors. What
 * differs is only what the two are: a module's revision names its similarity
 * floor (`moduleRetrieverRevision`), its sources are the module's, and the tool
 * is ABSENT also while the deployment keeps the module's texts out of the index
 * (`PM_KNOWLEDGE`). `newestRecordFor` is the one reading of the records.
 *
 * @module app-layer/services/knowledge-search-mount
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { vectorStoreEnabled } from '@/app-layer/repositories/vector-store-switch';
import { env } from '@/env';
import { deploymentRerankModel, modelOf, resolveEmbeddingRoute, retrieverRevisionKey, type RetrieverRevision } from '@/lib/ai/embeddings';
import {
    checkRagEvaluationRecord,
    checkRagEvaluationSet,
    RAG_OWN_READING_SOURCES,
    RagEvaluationRecordSchema,
    type RagEvaluationRecord,
    type RagEvaluationRefusal,
    type RagEvaluationSet,
    type RagGroundTruthModel,
    type RagOwnReadingSource,
    type RetrievalFloorFigures,
} from '@/lib/ai/evals/rag-record';
import { describeAnswerFloorReading, readAnswerFloors, readSourceFloors } from '@/lib/ai/evals/rag-answer-floors';
import { readRetrievalFloors } from '@/lib/ai/evals/rag-retrieval-floors';

import { deploymentParserRevision } from '@/lib/ai/parsing';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_KNOWLEDGE_TOOLS } from '@/lib/modules/knowledge-tools';
import { knowledgeRetrieverRevision, moduleRetrieverRevision, type EmbeddingRouteFacts } from './knowledge-search-revision';
import { KNOWLEDGE_SOURCE_MODELS, type KnowledgeSourceModel } from './knowledge-sources';
import { ragEvaluationMountInScope, type RagEvaluationMount } from './rag-evaluation-mount';

export const RAG_RECORDS_DIR = path.join('evals', 'rag', 'records');
export const RAG_SETS_DIR = path.join('evals', 'rag', 'sets');
export const COST_METER_DIR = path.join('evals', 'cost-meter');

/** The Ragas job's share in `shares.json`. */
const RAGAS_SHARE = 'ragas';

export type KnowledgeSearchMountRefusal =
    | 'RECORDS_UNREADABLE'
    | 'NO_RECORD'
    | 'NO_SET'
    | 'SET_NOT_AUTHORED'
    | 'COST_METER_UNREADABLE'
    | RagEvaluationRefusal
    | 'BUDGET_EXHAUSTED'
    | 'RECALL_NOT_MEASURED'
    | 'RECALL_BELOW_FLOOR'
    | 'LATENCY_NOT_MEASURED'
    | 'LATENCY_ABOVE_CEILING'
    | 'ANSWER_QUALITY_NOT_MEASURED'
    | 'ANSWER_QUALITY_BELOW_FLOOR'
    /** Of a module's search alone: the record vouches for none of its sources, so the tool could read nothing. */
    | 'NO_SOURCE_MEASURED';

export type KnowledgeSearchMount =
    | { readonly state: 'ABSENT'; readonly reason: 'VECTOR_STORE_DISABLED' | 'EMBEDDING_NOT_CONFIGURED' }
    | {
          readonly state: 'UNMOUNTED';
          readonly reason: KnowledgeSearchMountRefusal;
          readonly detail: string;
          readonly revision: RetrieverRevision;
      }
    | {
          readonly state: 'MOUNTED';
          readonly revision: RetrieverRevision;
          readonly record: { readonly file: string; readonly ranAt: string };
          readonly figures: RetrievalFloorFigures;
          /** The index sources this record measured, in index order: the only ones a search may read. */
          readonly sources: readonly KnowledgeSourceModel[];
          readonly evaluation?: never;
      }
    /**
     * The Ragas answer stage's own decision, for the run that produces the
     * record (`rag-evaluation-mount.ts`): no record yet, one tenant only, and
     * never in a production process.
     */
    | (RagEvaluationMount & { readonly record?: never; readonly figures?: never; readonly sources?: never });

/**
 * The index sources a question about each kind of ground truth is answered
 * from. A policy question covers both of the first two: the seed's evidence
 * PDF is a policy's own text, rendered to a file and parsed back.
 */
const SOURCES_ASKED_ABOUT: Readonly<Record<RagGroundTruthModel, readonly KnowledgeSourceModel[]>> = {
    Policy: ['PolicyVersion', 'FileRecord'],
    Control: ['Control'],
    QuestionnaireAnswerLibrary: ['QuestionnaireAnswerLibrary'],
    KnowledgeNote: ['KnowledgeNote'],
    // A module's texts are none of `search_knowledge`'s sources (`measuredModuleSources`).
    WorkItem: [],
    WorkItemComment: [],
    Page: [],
    PageComment: [],
};

/**
 * What a record that names no `corpusSources` was measured over: the member
 * was added with the third and fourth sources, so an older record's searches
 * ran over the first two, which were all there were.
 */
const SOURCES_BEFORE_THEY_WERE_STATED: readonly KnowledgeSourceModel[] = ['PolicyVersion', 'FileRecord'];

/**
 * The sources a record measured: held by its corpus AND asked about by its set,
 * and, for one that has a reading of its own, only when that reading is met
 * (`met`; none is by default). Pure.
 */
export function measuredSources(
    record: Pick<RagEvaluationRecord, 'corpusSources'>,
    set: Pick<RagEvaluationSet, 'cases'>,
    met: readonly RagOwnReadingSource[] = [],
): KnowledgeSourceModel[] {
    const held = new Set<string>(record.corpusSources ?? SOURCES_BEFORE_THEY_WERE_STATED);
    const asked = new Set<string>(set.cases.flatMap((c) => c.groundTruth.refs.flatMap((g) => SOURCES_ASKED_ABOUT[g.sourceModel])));
    const closed = new Set<string>(RAG_OWN_READING_SOURCES.filter((s) => !met.includes(s)));
    return KNOWLEDGE_SOURCE_MODELS.filter((m) => held.has(m) && asked.has(m) && !closed.has(m));
}

/**
 * The sources a mounted search may read. The evaluation's own mount reads every
 * source, because measuring a source nobody may search yet is its purpose.
 */
export function searchableSources(mount: Extract<KnowledgeSearchMount, { state: 'MOUNTED' }>): readonly KnowledgeSourceModel[] {
    return mount.evaluation !== undefined ? KNOWLEDGE_SOURCE_MODELS : mount.sources;
}

/** Test seams. Production passes nothing: the env decides the route and the working directory holds the files. */
export interface ResolveKnowledgeSearchMountOptions {
    /** Overrides `VECTOR_STORE_BACKEND`. */
    readonly storeEnabled?: boolean;
    /** Overrides the embedding route: the model and dimensions it serves, or `null` for none configured. */
    readonly route?: { readonly model: string; readonly dimensions: number } | null;
    /** The directory `evals/` is read under. */
    readonly root?: string;
    /** Overrides the deployment's parser revision (`deploymentParserRevision()`); `null` = no parser. */
    readonly parserRevision?: string | null;
    /** Overrides the deployment's rerank model (`deploymentRerankModel()`); `null` = no reranker. */
    readonly rerankModel?: string | null;
}

/** Every `.json` file in a directory, parsed. Throws on an unreadable one: one is never skipped. */
function readJsonFiles(dir: string): { file: string; raw: unknown }[] {
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((file) => ({ file, raw: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as unknown }));
}

function currentRoute(): EmbeddingRouteFacts | null {
    const route = resolveEmbeddingRoute();
    return route.ok ? { model: modelOf(route.specifier), dimensions: route.dimensions } : null;
}

/** The record's own revision key, or null when it cannot be keyed (the schema check refuses it first). */
function recordKey(raw: unknown): string | null {
    const parsed = RagEvaluationRecordSchema.shape.retrieverRevision.safeParse((raw as { retrieverRevision?: unknown } | null)?.retrieverRevision);
    if (!parsed.success) return null;
    try {
        return retrieverRevisionKey(parsed.data);
    } catch {
        return null;
    }
}

export function resolveKnowledgeSearchMount(opts: ResolveKnowledgeSearchMountOptions = {}): KnowledgeSearchMount {
    const storeOn = opts.storeEnabled ?? vectorStoreEnabled();
    if (!storeOn) return { state: 'ABSENT', reason: 'VECTOR_STORE_DISABLED' };
    const route = 'route' in opts ? opts.route : currentRoute();
    if (!route) return { state: 'ABSENT', reason: 'EMBEDDING_NOT_CONFIGURED' };

    // The chunker term names the parser too (document parsing Phase 2.3):
    // configuring one, or moving it to another release, is a new revision, so
    // the gate refuses until a record measured under it lands.
    const parserRevision = 'parserRevision' in opts ? (opts.parserRevision ?? null) : deploymentParserRevision();
    // So does the reranker (Retriever Phase 2.2): configuring one is a new
    // revision, refused until a record measured with it lands.
    const rerankModel = 'rerankModel' in opts ? (opts.rerankModel ?? null) : deploymentRerankModel();
    const revision = knowledgeRetrieverRevision(route, parserRevision, rerankModel);
    const newest = newestRecordFor(revision, opts.root);
    if (!newest.passes) return { state: 'UNMOUNTED', reason: newest.reason, detail: newest.detail, revision };
    const readings = readSourceFloors(newest.check);
    const sources = measuredSources(newest.check.record, newest.set, RAG_OWN_READING_SOURCES.filter((s) => readings[s].meets));
    return { state: 'MOUNTED', revision, record: newest.record, figures: newest.check.retrievalFloors, sources };
}

type CheckedRecord = Extract<ReturnType<typeof checkRagEvaluationRecord>, { ok: true }>;

/** What the newest committed record of a revision says: it passes every floor, or why the tool stays closed. */
type NewestRecord =
    | { readonly passes: true; readonly check: CheckedRecord; readonly set: RagEvaluationSet; readonly record: { readonly file: string; readonly ranAt: string } }
    | { readonly passes: false; readonly reason: KnowledgeSearchMountRefusal; readonly detail: string };

/** The one reading of the committed records, for every search that a record opens (the header). */
function newestRecordFor(revision: RetrieverRevision, root: string | undefined): NewestRecord {
    const key = retrieverRevisionKey(revision);
    const unmounted = (reason: KnowledgeSearchMountRefusal, detail: string): NewestRecord => ({ passes: false, reason, detail });

    // The production reads are spelled out literally so
    // tests/guardrails/catalogue-reaches-production.test.ts can derive each
    // directory and hold the runtime image to copying it. `root` is the
    // test seam.
    const recordsDir = root !== undefined ? path.join(root, RAG_RECORDS_DIR) : path.join(process.cwd(), 'evals/rag/records');
    const setsDir = root !== undefined ? path.join(root, RAG_SETS_DIR) : path.join(process.cwd(), 'evals/rag/sets');
    const meterDir = root !== undefined ? path.join(root, COST_METER_DIR) : path.join(process.cwd(), 'evals/cost-meter');

    let records: { file: string; raw: unknown }[];
    try {
        records = readJsonFiles(recordsDir);
    } catch (e) {
        return unmounted('RECORDS_UNREADABLE', e instanceof Error ? e.message : String(e));
    }

    // Every record is schema-checked before any is ordered: a malformed one
    // cannot be ruled out as this revision's newest.
    const mine: { file: string; raw: unknown; ranAt: string; at: number }[] = [];
    let others = 0;
    for (const r of records) {
        const parsed = RagEvaluationRecordSchema.safeParse(r.raw);
        if (!parsed.success) {
            return unmounted('MALFORMED_RECORD', `${r.file}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
        }
        if (recordKey(r.raw) !== key) {
            others += 1;
            continue;
        }
        mine.push({ file: r.file, raw: r.raw, ranAt: parsed.data.ranAt, at: Date.parse(parsed.data.ranAt) });
    }
    mine.sort((a, b) => (a.at === b.at ? a.file.localeCompare(b.file) : a.at - b.at));
    const newest = mine[mine.length - 1];
    if (!newest) {
        return unmounted(
            'NO_RECORD',
            `no record under ${RAG_RECORDS_DIR} is for this retriever revision (${revision.embeddingModel}, ${revision.dimensions} dimensions)` +
                (others > 0 ? `; ${others} record(s) are for other revisions` : ''),
        );
    }

    // The set the record answers, found by its content hash among the
    // committed sets. Only an AUTHORED set opens the gate.
    let sets: { file: string; raw: unknown }[];
    try {
        sets = readJsonFiles(setsDir);
    } catch (e) {
        return unmounted('NO_SET', e instanceof Error ? e.message : String(e));
    }
    const wanted = (newest.raw as { setHash: string }).setHash;
    const set = sets
        .map((s) => ({ ...s, check: checkRagEvaluationSet(s.raw) }))
        .find((s) => s.check.ok && s.check.hash === wanted);
    if (!set || !set.check.ok) return unmounted('NO_SET', `${newest.file} answers ${wanted}, which no set under ${RAG_SETS_DIR} hashes to`);
    if (set.check.set.provenance !== 'authored') {
        return unmounted('SET_NOT_AUTHORED', `${newest.file} answers ${set.file}, a ${set.check.set.provenance} set`);
    }

    // The cost meter's facts: the price table by the hash of its exact bytes,
    // and the Ragas job's share.
    let priceTable: { hash: string; models: string[] };
    let shareUsd: number;
    try {
        const priceBytes = fs.readFileSync(path.join(meterDir, 'prices.json'));
        const prices = JSON.parse(priceBytes.toString('utf-8')) as { models?: Record<string, unknown> };
        priceTable = {
            hash: `sha256:${createHash('sha256').update(priceBytes).digest('hex')}`,
            models: Object.keys(prices.models ?? {}),
        };
        const shares = JSON.parse(fs.readFileSync(path.join(meterDir, 'shares.json'), 'utf-8')) as {
            shares?: Record<string, { usd?: unknown }>;
        };
        const usd = shares.shares?.[RAGAS_SHARE]?.usd;
        if (typeof usd !== 'number' || !Number.isFinite(usd)) throw new Error(`shares.json names no ${RAGAS_SHARE} share`);
        shareUsd = usd;
    } catch (e) {
        return unmounted('COST_METER_UNREADABLE', e instanceof Error ? e.message : String(e));
    }

    const check = checkRagEvaluationRecord(newest.raw, set.raw, { priceTable, shareUsd });
    if (!check.ok) return unmounted(check.reason, `${newest.file}: ${check.detail}`);
    if (!check.floor.eligible) return unmounted('BUDGET_EXHAUSTED', `${newest.file}: a run the budget stopped never passes a floor`);

    // D-L4-9's floors, read through the one function the nightly reads them
    // through: a null figure is "not assessed", never a pass.
    const figures = check.retrievalFloors;
    const floors = readRetrievalFloors(figures);
    if (floors.recallAt10VsExact.meets === null) {
        return unmounted('RECALL_NOT_MEASURED', `${newest.file}: no probe carried an exact top-10`);
    }
    if (!floors.recallAt10VsExact.meets) {
        return unmounted(
            'RECALL_BELOW_FLOOR',
            `${newest.file}: recall@10 against exact search is ${figures.recallAt10VsExact?.toFixed(4)}, the floor (D-L4-9) is ${floors.recallAt10VsExact.floor}`,
        );
    }
    if (floors.p95LatencyMs.meets === null) return unmounted('LATENCY_NOT_MEASURED', `${newest.file}: no probe carried a latency`);
    if (!floors.p95LatencyMs.meets) {
        return unmounted(
            'LATENCY_ABOVE_CEILING',
            `${newest.file}: p95 latency is ${figures.p95LatencyMs} ms, the ceiling (D-L4-9) is ${floors.p95LatencyMs.floor} ms`,
        );
    }
    // The answer-quality floors (Ragas 2.1, D-EV-12), read through the one
    // function the nightly reads them through. Not measured is under floor.
    const answers = readAnswerFloors(check.floorAggregates);
    if (!answers.allMet) {
        const detail = `${newest.file}: ${answers.underFloor.map(describeAnswerFloorReading).join('; ')} (D-EV-12)`;
        const missed = answers.underFloor.some((x) => x.meets === false);
        return unmounted(missed ? 'ANSWER_QUALITY_BELOW_FLOOR' : 'ANSWER_QUALITY_NOT_MEASURED', detail);
    }
    return { passes: true, check, set: set.check.set, record: { file: newest.file, ranAt: newest.ranAt } };
}

export type ModuleKnowledgeMount =
    | {
          readonly state: 'ABSENT';
          readonly reason: 'MODULE_HAS_NO_TOOL' | 'MODULE_KNOWLEDGE_OFF' | 'VECTOR_STORE_DISABLED' | 'EMBEDDING_NOT_CONFIGURED';
      }
    | {
          readonly state: 'UNMOUNTED';
          readonly reason: KnowledgeSearchMountRefusal;
          readonly detail: string;
          readonly revision: ModuleRetrieverRevision;
      }
    | {
          readonly state: 'MOUNTED';
          readonly revision: ModuleRetrieverRevision;
          readonly record: { readonly file: string; readonly ranAt: string };
          /** The module's sources this record measured: the only ones the tool may read. */
          readonly sources: readonly string[];
          readonly evaluation?: never;
      }
    /** The evaluation's own decision: every source of the module, for one tenant (`rag-evaluation-mount.ts`). */
    | {
          readonly state: 'MOUNTED';
          readonly revision: ModuleRetrieverRevision;
          readonly evaluation: RagEvaluationMount['evaluation'];
          readonly record?: never;
          readonly sources?: never;
      };

type ModuleRetrieverRevision = ReturnType<typeof moduleRetrieverRevision>;

/** The module's sources a record measured: held by its corpus AND asked about by its set, by the names the module gives them. Pure. */
export function measuredModuleSources(record: Pick<RagEvaluationRecord, 'corpusSources'>, set: Pick<RagEvaluationSet, 'cases'>): string[] {
    const asked = new Set<string>(set.cases.flatMap((c) => c.groundTruth.refs.map((r) => r.sourceModel)));
    return (record.corpusSources ?? []).filter((s) => asked.has(s));
}

/** Test seams, as `ResolveKnowledgeSearchMountOptions`'; `moduleOpen` overrides the deployment's switch for the module's texts. */
export interface ResolveModuleKnowledgeMountOptions extends Pick<ResolveKnowledgeSearchMountOptions, 'storeEnabled' | 'route' | 'root'> {
    readonly moduleOpen?: boolean;
}

/** Whether a module's search by meaning is offered as a tool (the header). */
export function resolveModuleKnowledgeMount(module: GrantedModuleId, opts: ResolveModuleKnowledgeMountOptions = {}): ModuleKnowledgeMount {
    const tool = MODULE_KNOWLEDGE_TOOLS[module];
    if (!tool) return { state: 'ABSENT', reason: 'MODULE_HAS_NO_TOOL' };
    if (!(opts.moduleOpen ?? env[tool.openWith] === '1')) return { state: 'ABSENT', reason: 'MODULE_KNOWLEDGE_OFF' };
    if (!(opts.storeEnabled ?? vectorStoreEnabled())) return { state: 'ABSENT', reason: 'VECTOR_STORE_DISABLED' };
    const route = 'route' in opts ? opts.route : currentRoute();
    if (!route) return { state: 'ABSENT', reason: 'EMBEDDING_NOT_CONFIGURED' };
    const revision = moduleRetrieverRevision(route, tool);
    const newest = newestRecordFor(revision, opts.root);
    if (!newest.passes) return { state: 'UNMOUNTED', reason: newest.reason, detail: newest.detail, revision };
    const sources = measuredModuleSources(newest.check.record, newest.set);
    if (sources.length === 0) return { state: 'UNMOUNTED', reason: 'NO_SOURCE_MEASURED', detail: `${newest.record.file}: measured none of the module's sources`, revision };
    return { state: 'MOUNTED', revision, record: newest.record, sources };
}

let cached: KnowledgeSearchMount | null = null;

/**
 * The process's answer. The route is env and the records ship in the image, so
 * neither changes while the process runs; resolved once.
 *
 * Inside the Ragas answer stage's scope (`withRagEvaluationMount`) the
 * stage's own decision answers instead, so the run that produces the first
 * record can be offered the tool it measures. That scope has one opener, which
 * nothing under `src/` imports, and a production process ignores it — see
 * `rag-evaluation-mount.ts`.
 */
export function getKnowledgeSearchMount(): KnowledgeSearchMount {
    const evaluating = ragEvaluationMountInScope();
    // An evaluation of a module's search mounts that search and nothing else.
    if (evaluating !== undefined && evaluating.evaluation.module === undefined) return evaluating;
    if (cached === null) cached = resolveKnowledgeSearchMount();
    return cached;
}

const cachedModules = new Map<GrantedModuleId, ModuleKnowledgeMount>();

/** The process's answer for a module's tool, resolved once, or the evaluation's own inside its scope. */
export function getModuleKnowledgeMount(module: GrantedModuleId): ModuleKnowledgeMount {
    const evaluating = ragEvaluationMountInScope();
    if (evaluating !== undefined && evaluating.evaluation.module === module) {
        const { revision, evaluation } = evaluating;
        // A module's revision always names its floor; one that does not is no decision about a module.
        if (revision.minSimilarity !== undefined) return { state: 'MOUNTED', revision: { ...revision, minSimilarity: revision.minSimilarity }, evaluation };
    }
    let mount = cachedModules.get(module);
    if (!mount) cachedModules.set(module, (mount = resolveModuleKnowledgeMount(module)));
    return mount;
}

/** Is `search_knowledge` offered by this process? */
export function knowledgeSearchMounted(): boolean {
    return getKnowledgeSearchMount().state === 'MOUNTED';
}
