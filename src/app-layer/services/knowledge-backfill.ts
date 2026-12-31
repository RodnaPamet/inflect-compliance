/**
 * Index the sources a tenant stored BEFORE the knowledge index was turned on
 * (vector store Phase 2, `docs/ai-architecture/weaviate.md`).
 *
 * The index is fed by write paths: approving a policy version, storing an
 * evidence file, saving a control or accepting a questionnaire answer enqueues
 * `knowledge-index` for that row. A row written while the index was off, or
 * before its source was one of the index's (controls and answers, Phase 2.5),
 * was never enqueued, and nothing revisits it, so a tenant that turns the
 * index on searches only what it stores afterwards. This finds those rows and
 * enqueues the SAME job the write paths enqueue. It indexes nothing itself.
 *
 * What it reads, per tenant: the ids of approved versions of live policies,
 * the ids of files a live, unarchived evidence record holds, the ids of the
 * tenant's own live, applicable controls, the id of the newest saved answer to
 * each questionnaire question, and which of those already have a chunk. It
 * reads no text and no file bytes.
 *
 * What it decides: only "this row has no chunk yet". Whether a row belongs in
 * the index (approved, not infected, not replaced, ...) is the job's decision, read
 * again from the row by `KNOWLEDGE_SOURCES`; a candidate the job finds not
 * indexable is a labelled skip there, never an error here. A source whose
 * text yields no chunk (an empty document) stays a candidate and is offered
 * again by a later run, which the job answers the same way.
 *
 * The workspace's vault notes are counted, not listed: each note says itself
 * whether the index covers it, and ONE `notes-index` job walks them all.
 *
 * Files are enqueued for the nightly parser window, as a new upload is, since
 * the parsing service runs only then. Every other source runs at once, and is
 * offered first, so a deployment with no parser still gets them.
 *
 * Bounded: at most `BACKFILL_MAX_PER_SOURCE` rows of each source are offered
 * per run, out of at most `BACKFILL_MAX_READ` ids read. A source with more of
 * either says so (`truncated`), never a silent stop; running it again
 * continues, because the cap counts the rows with no chunk, and those the
 * first run indexed no longer are.
 *
 * @module app-layer/services/knowledge-backfill
 */
import { runInTenantContext } from '@/lib/db/rls-middleware';
import {
    enqueueKnowledgeIndex,
    enqueueKnowledgeIndexForControls,
    enqueueKnowledgeIndexForFiles,
    enqueueKnowledgeIndexForLibraryAnswers,
    enqueueNotesIndex,
    type KnowledgeIndexEnqueueResult,
} from '../jobs/knowledge-index-enqueue';
import { NotesVaultRepository } from '../repositories/NotesVaultRepository';
import { indexContext } from './knowledge-index';
import type { KnowledgeSourceModel } from './knowledge-sources';

/** The most rows of one source a single run offers the index. */
export const BACKFILL_MAX_PER_SOURCE = 500;

/** The most ids of one source a run reads to find them. Far past any tenant's register; under Postgres's bind limit. */
export const BACKFILL_MAX_READ = 20_000;

/** One figure per source, in the order a run offers them. */
export interface KnowledgeBackfillCounts {
    readonly policyVersions: number;
    readonly controls: number;
    readonly questionnaireAnswers: number;
    readonly notes: number;
    readonly files: number;
}

export interface KnowledgeBackfillPlan {
    /** Approved versions of live policies with no chunk. */
    readonly policyVersionIds: readonly string[];
    /** The tenant's own live, applicable controls with no chunk. */
    readonly controlIds: readonly string[];
    /** The newest saved answer to each questionnaire question, with no chunk. */
    readonly answerIds: readonly string[];
    /** Vault notes the index does not cover as they are now. */
    readonly unindexedNotes: number;
    /** Files a live evidence record holds, with no chunk. */
    readonly fileRecordIds: readonly string[];
    /** Rows of each source that already have a chunk and are left alone. */
    readonly alreadyIndexed: KnowledgeBackfillCounts;
    /** A source had more rows than a run offers or reads; run again after this run's jobs finish. */
    readonly truncated: Readonly<Record<keyof KnowledgeBackfillCounts, boolean>>;
}

export type KnowledgeBackfillResult =
    | { readonly outcome: 'PLANNED'; readonly plan: KnowledgeBackfillPlan }
    | {
          readonly outcome: 'ENQUEUED';
          readonly plan: KnowledgeBackfillPlan;
          readonly enqueued: KnowledgeBackfillCounts;
      }
    | {
          readonly outcome: 'REFUSED';
          readonly reason: Extract<KnowledgeIndexEnqueueResult, { enqueued: false }>['reason'] | 'PARSER_NOT_CONFIGURED';
          readonly plan: KnowledgeBackfillPlan;
          /** What was enqueued before the refusal (only files need the parser). */
          readonly enqueued: KnowledgeBackfillCounts;
      };

/** The ids among `ids` that have at least one chunk. */
async function indexedAmong(tenantId: string, sourceModel: KnowledgeSourceModel, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const ctx = indexContext(tenantId);
    const rows = await runInTenantContext(ctx, (db) =>
        db.knowledgeChunk.findMany({
            where: { tenantId, sourceModel, sourceId: { in: [...ids] } },
            select: { sourceId: true },
            distinct: ['sourceId'],
            take: ids.length,
        }),
    );
    return new Set(rows.map((r) => r.sourceId));
}

/** Of the ids read (one past the bound), what a run offers and what it says about the rest. */
async function sortOut(tenantId: string, sourceModel: KnowledgeSourceModel, read: readonly string[]) {
    const ids = read.slice(0, BACKFILL_MAX_READ);
    const indexed = await indexedAmong(tenantId, sourceModel, ids);
    const missing = ids.filter((id) => !indexed.has(id));
    return {
        offered: missing.slice(0, BACKFILL_MAX_PER_SOURCE),
        indexed: indexed.size,
        cut: missing.length > BACKFILL_MAX_PER_SOURCE || read.length > BACKFILL_MAX_READ,
    };
}

/** What a run would enqueue for this tenant. Reads ids only; writes nothing. */
export async function planKnowledgeBackfill(tenantId: string): Promise<KnowledgeBackfillPlan> {
    const ctx = indexContext(tenantId);
    const take = BACKFILL_MAX_READ + 1;
    const [approvals, controls, answers, evidence, indexedNotes, unindexedNotes] = await runInTenantContext(ctx, async (db) => {
        const a = await db.policyApproval.findMany({
            where: { tenantId, status: 'APPROVED', policy: { deletedAt: null } },
            select: { policyVersionId: true },
            distinct: ['policyVersionId'],
            orderBy: { policyVersionId: 'asc' },
            take,
        });
        const c = await db.control.findMany({
            where: { tenantId, deletedAt: null, applicability: 'APPLICABLE' },
            select: { id: true },
            orderBy: { id: 'asc' },
            take,
        });
        const q = await db.questionnaireAnswerLibrary.findMany({
            where: { tenantId },
            select: { id: true },
            distinct: ['questionText'],
            // The newest per question: the only one the index keeps.
            orderBy: [{ questionText: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
            take,
        });
        const e = await db.evidence.findMany({
            where: { tenantId, deletedAt: null, isArchived: false, fileRecordId: { not: null } },
            select: { fileRecordId: true },
            distinct: ['fileRecordId'],
            orderBy: { fileRecordId: 'asc' },
            take,
        });
        return [a, c, q, e, await NotesVaultRepository.countIndexed(db, ctx), await NotesVaultRepository.countUnindexed(db, ctx)] as const;
    });
    const [versions, liveControls, savedAnswers, files] = await Promise.all([
        sortOut(tenantId, 'PolicyVersion', approvals.map((r) => r.policyVersionId)),
        sortOut(tenantId, 'Control', controls.map((r) => r.id)),
        sortOut(tenantId, 'QuestionnaireAnswerLibrary', answers.map((r) => r.id)),
        sortOut(tenantId, 'FileRecord', evidence.map((r) => r.fileRecordId).filter((id): id is string => typeof id === 'string')),
    ]);
    return {
        policyVersionIds: versions.offered,
        controlIds: liveControls.offered,
        answerIds: savedAnswers.offered,
        unindexedNotes,
        fileRecordIds: files.offered,
        alreadyIndexed: {
            policyVersions: versions.indexed,
            controls: liveControls.indexed,
            questionnaireAnswers: savedAnswers.indexed,
            notes: indexedNotes,
            files: files.indexed,
        },
        truncated: {
            policyVersions: versions.cut,
            controls: liveControls.cut,
            questionnaireAnswers: savedAnswers.cut,
            // The notes' own job walks all of them.
            notes: false,
            files: files.cut,
        },
    };
}

/**
 * Plan, and with `confirm` enqueue. Without it nothing is written, so the
 * default is a preview. A deployment whose index or parser is off is REFUSED
 * with the switch's name rather than reported as "0 enqueued".
 */
export async function backfillTenantKnowledge(input: {
    readonly tenantId: string;
    readonly confirm: boolean;
    readonly now?: Date;
}): Promise<KnowledgeBackfillResult> {
    const plan = await planKnowledgeBackfill(input.tenantId);
    if (!input.confirm) return { outcome: 'PLANNED', plan };

    let policyVersions = 0;
    const done = (rest: Partial<KnowledgeBackfillCounts> = {}): KnowledgeBackfillCounts => ({ policyVersions, controls: 0, questionnaireAnswers: 0, notes: 0, files: 0, ...rest });
    for (const sourceId of plan.policyVersionIds) {
        const r = await enqueueKnowledgeIndex({ tenantId: input.tenantId, sourceModel: 'PolicyVersion', sourceId });
        if (r.enqueued) policyVersions += 1;
        // The switches are deployment-wide: the first refusal is every row's.
        else if (r.reason !== 'QUEUE_ERROR') return { outcome: 'REFUSED', reason: r.reason, plan, enqueued: done() };
    }
    const ctx = { tenantId: input.tenantId };
    const { enqueued: controls, skipped: controlsSkipped } = await enqueueKnowledgeIndexForControls(ctx, plan.controlIds);
    const { enqueued: questionnaireAnswers, skipped: answersSkipped } = await enqueueKnowledgeIndexForLibraryAnswers(ctx, plan.answerIds);
    const notesQueued = plan.unindexedNotes > 0 ? await enqueueNotesIndex(ctx) : undefined;
    const notes = notesQueued?.enqueued ? plan.unindexedNotes : 0;
    const refused = [controlsSkipped, answersSkipped, notesQueued].find((s) => s && !s.enqueued && s.reason !== 'QUEUE_ERROR');
    if (refused && !refused.enqueued) {
        return { outcome: 'REFUSED', reason: refused.reason, plan, enqueued: done({ controls, questionnaireAnswers, notes }) };
    }
    const files = await enqueueKnowledgeIndexForFiles(ctx, plan.fileRecordIds, 'parser-window', input.now);
    if (files.skipped && !files.skipped.enqueued) {
        return { outcome: 'REFUSED', reason: files.skipped.reason, plan, enqueued: done({ controls, questionnaireAnswers, notes }) };
    }
    return { outcome: 'ENQUEUED', plan, enqueued: done({ controls, questionnaireAnswers, notes, files: files.enqueued }) };
}
