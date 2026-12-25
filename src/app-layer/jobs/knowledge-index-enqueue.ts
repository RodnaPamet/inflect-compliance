/**
 * Enqueue the `knowledge-index` job for one source row (vector store Phase
 * 2.2, `docs/ai-architecture/weaviate.md`).
 *
 * Called by a source's write path AFTER its transaction commits, so the job
 * reads the committed row; never from inside the transaction, where a job
 * could run before the commit and read the old text, or after a rollback and
 * index text that was never stored.
 *
 * ── Off means nothing is enqueued ───────────────────────────────────────
 *
 * With the vector store off (`VECTOR_STORE_BACKEND` is not `pgvector`) or no
 * embedding route configured (`AI_EMBED_LOCAL_*`), this returns without
 * touching the queue, so a deployment that has not turned the index on pays
 * nothing on the write path and fills no failed set. The job asks the same two
 * questions again, per tenant residency, before it reads anything.
 *
 * ── Never fails the write ───────────────────────────────────────────────
 *
 * The caller's write has committed; an index that could not be queued is a
 * stale index, not a failed write. A queue error is logged and returned, never
 * thrown, and `scripts/knowledge-reindex.ts` rebuilds from the stored chunks.
 *
 * @module app-layer/jobs/knowledge-index-enqueue
 */
import { vectorStoreEnabled } from '@/app-layer/repositories/vector-store-switch';
import type { RequestContext } from '@/app-layer/types';
import { resolveEmbeddingRoute } from '@/lib/ai/embeddings';
import { logger } from '@/lib/observability/logger';
import type { KnowledgeSourceModel } from '../services/knowledge-sources';
import { enqueue } from './queue';
import type { NotesIndexPayload } from './types';

export type KnowledgeIndexEnqueueResult =
    | { readonly enqueued: true }
    | {
          readonly enqueued: false;
          readonly reason: 'VECTOR_STORE_DISABLED' | 'EMBEDDING_NOT_CONFIGURED' | 'QUEUE_ERROR';
      };

/** Both switches on? The same two questions the job asks first, without a tenant read. */
function indexIsOn(): KnowledgeIndexEnqueueResult | null {
    if (!vectorStoreEnabled()) return { enqueued: false, reason: 'VECTOR_STORE_DISABLED' };
    if (!resolveEmbeddingRoute().ok) return { enqueued: false, reason: 'EMBEDDING_NOT_CONFIGURED' };
    return null;
}

/**
 * The most approved versions one policy-level change re-indexes. A policy
 * gains one approved version per review cycle; past this the change re-indexes
 * the newest and logs that it stopped, and `scripts/knowledge-reindex.ts` is
 * the tool for the rest.
 */
export const MAX_POLICY_VERSIONS_PER_ENQUEUE = 200;

/**
 * Re-index every APPROVED version of these policies — after a change to the
 * policy rather than to one version: a soft delete (the job then removes their
 * chunks, `PARENT_DELETED`) or a restore (the job puts them back). Reads
 * nothing while the index is off.
 */
export async function enqueueKnowledgeIndexForPolicies(
    ctx: RequestContext,
    policyIds: readonly string[],
): Promise<{ enqueued: number; skipped?: KnowledgeIndexEnqueueResult }> {
    const off = indexIsOn();
    if (off) return { enqueued: 0, skipped: off };
    if (policyIds.length === 0) return { enqueued: 0 };
    let rows: Array<{ policyVersionId: string }>;
    try {
        // Loaded only when the index is on: this module sits on usecases'
        // write paths, and the database client is theirs to load, not ours.
        const { runInTenantContext } = await import('@/lib/db/rls-middleware');
        rows = await runInTenantContext(ctx, (db) =>
            db.policyApproval.findMany({
                where: { tenantId: ctx.tenantId, policyId: { in: [...policyIds] }, status: 'APPROVED' },
                select: { policyVersionId: true },
                distinct: ['policyVersionId'],
                orderBy: { policyVersionId: 'asc' },
                take: MAX_POLICY_VERSIONS_PER_ENQUEUE * policyIds.length + 1,
            }),
        );
    } catch (err) {
        // The caller's write has committed: a read that failed here is a stale
        // index, never a failed write (see the module header).
        logger.warn('knowledge_index.enqueue_failed', {
            component: 'knowledge-index',
            tenantId: ctx.tenantId,
            policies: policyIds.length,
            error: err instanceof Error ? err.message : String(err),
        });
        return { enqueued: 0, skipped: { enqueued: false, reason: 'QUEUE_ERROR' } };
    }
    const versionIds = rows.map((r) => r.policyVersionId);
    if (versionIds.length > MAX_POLICY_VERSIONS_PER_ENQUEUE * policyIds.length) {
        logger.warn('knowledge_index.enqueue_truncated', {
            component: 'knowledge-index',
            tenantId: ctx.tenantId,
            policies: policyIds.length,
            cap: MAX_POLICY_VERSIONS_PER_ENQUEUE * policyIds.length,
        });
        versionIds.length = MAX_POLICY_VERSIONS_PER_ENQUEUE * policyIds.length;
    }
    let enqueued = 0;
    for (const sourceId of versionIds) {
        const r = await enqueueKnowledgeIndex({
            tenantId: ctx.tenantId,
            sourceModel: 'PolicyVersion',
            sourceId,
            requestId: ctx.requestId,
        });
        if (r.enqueued) enqueued += 1;
    }
    return { enqueued };
}

export async function enqueueKnowledgeIndex(input: {
    tenantId: string;
    sourceModel: KnowledgeSourceModel;
    sourceId: string;
    requestId?: string;
}): Promise<KnowledgeIndexEnqueueResult> {
    const off = indexIsOn();
    if (off) return off;
    try {
        await enqueue('knowledge-index', {
            tenantId: input.tenantId,
            sourceModel: input.sourceModel,
            sourceId: input.sourceId,
            requestId: input.requestId,
        });
        return { enqueued: true };
    } catch (err) {
        logger.warn('knowledge_index.enqueue_failed', {
            component: 'knowledge-index',
            tenantId: input.tenantId,
            sourceModel: input.sourceModel,
            sourceId: input.sourceId,
            error: err instanceof Error ? err.message : String(err),
        });
        return { enqueued: false, reason: 'QUEUE_ERROR' };
    }
}

/**
 * Index (or un-index) rows whose own text IS the source — controls
 * and saved questionnaire answers — after the write that changed them commits.
 * One job per distinct id. A pack install can create hundreds of controls, so
 * the first queue error ends the loop: the queue is down, and asking it again
 * for every remaining row would hold the caller's request for nothing.
 * `scripts/knowledge-backfill.ts` finds whatever was not queued.
 */
async function enqueueRows(
    ctx: { readonly tenantId: string; readonly requestId?: string },
    sourceModel: KnowledgeSourceModel,
    ids: ReadonlyArray<string | null | undefined>,
): Promise<{ enqueued: number; skipped?: KnowledgeIndexEnqueueResult }> {
    const off = indexIsOn();
    if (off) return { enqueued: 0, skipped: off };
    let enqueued = 0;
    for (const sourceId of new Set(ids)) {
        if (!sourceId) continue;
        const r = await enqueueKnowledgeIndex({ tenantId: ctx.tenantId, sourceModel, sourceId, requestId: ctx.requestId });
        if (!r.enqueued) return { enqueued, skipped: r };
        enqueued += 1;
    }
    return { enqueued };
}

/**
 * After a control is created, its text or applicability changes, or it is
 * deleted or restored. The index job decides which of those leaves it indexed.
 */
export function enqueueKnowledgeIndexForControls(
    ctx: { readonly tenantId: string; readonly requestId?: string },
    controlIds: ReadonlyArray<string | null | undefined>,
): Promise<{ enqueued: number; skipped?: KnowledgeIndexEnqueueResult }> {
    return enqueueRows(ctx, 'Control', controlIds);
}

/** After an accepted questionnaire answer is saved to the workspace's library. */
export function enqueueKnowledgeIndexForLibraryAnswers(
    ctx: { readonly tenantId: string; readonly requestId?: string },
    answerIds: ReadonlyArray<string | null | undefined>,
): Promise<{ enqueued: number; skipped?: KnowledgeIndexEnqueueResult }> {
    return enqueueRows(ctx, 'QuestionnaireAnswerLibrary', answerIds);
}

/**
 * Index the workspace's changed notes, and clear the chunks of removed ones,
 * after an import finishes or the vault is deleted. One job per workspace: a
 * request while one waits joins it, and a request while one runs is kept and
 * runs after it, which is also how the job continues its own walk.
 */
export async function enqueueNotesIndex(
    ctx: { readonly tenantId: string; readonly requestId?: string },
    walk?: NotesIndexPayload['walk'],
): Promise<KnowledgeIndexEnqueueResult> {
    const off = indexIsOn();
    if (off) return off;
    try {
        await enqueue(
            'notes-index',
            { tenantId: ctx.tenantId, requestId: ctx.requestId, ...(walk ? { walk } : {}) },
            { deduplication: { id: `notes-index-${ctx.tenantId}`, keepLastIfActive: true } },
        );
        return { enqueued: true };
    } catch (err) {
        logger.warn('knowledge_index.enqueue_failed', {
            component: 'knowledge-index',
            tenantId: ctx.tenantId,
            sourceModel: 'KnowledgeNote',
            error: err instanceof Error ? err.message : String(err),
        });
        return { enqueued: false, reason: 'QUEUE_ERROR' };
    }
}

/** When a file's index run should run: now, or inside the nightly parser window. */
export type FileIndexTiming = 'now' | 'parser-window';

/**
 * The parsing service runs as a nightly batch (production Compose `docling`,
 * started 00:15 UTC and removed 01:45 UTC; `deploy/parser/`). A run that
 * parses is delayed into that window, starting no earlier than
 * `PARSER_WINDOW_START_MINUTE` (a margin for the container to load its models)
 * and run at once when that minute has come and `PARSER_WINDOW_END_MINUTE`
 * has not. A run that only REMOVES chunks (a replaced file, a deleted record)
 * reads no parser and is never delayed.
 */
export const PARSER_WINDOW_START_MINUTE = 30; // 00:30 UTC
export const PARSER_WINDOW_END_MINUTE = 90; // 01:30 UTC

/** Milliseconds from `now` until the parser window opens; 0 inside it. Pure. */
export function parserWindowDelayMs(now: Date): number {
    const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
    if (minuteOfDay >= PARSER_WINDOW_START_MINUTE && minuteOfDay < PARSER_WINDOW_END_MINUTE) return 0;
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, PARSER_WINDOW_START_MINUTE));
    if (start.getTime() <= now.getTime()) start.setUTCDate(start.getUTCDate() + 1);
    return start.getTime() - now.getTime();
}

/**
 * Index (or un-index) evidence files (document parsing Phase 2.1/2.4), after
 * the write that changed them commits. Nothing is enqueued while the index is
 * off OR no parsing service is configured: with `DOC_PARSER_BASE_URL` unset a
 * file is never indexed, which is the behaviour before Phase 2 (G9). Never
 * throws: like every enqueue here, a failure is a stale index, not a failed write.
 */
export async function enqueueKnowledgeIndexForFiles(
    ctx: { readonly tenantId: string; readonly requestId?: string },
    fileRecordIds: ReadonlyArray<string | null | undefined>,
    timing: FileIndexTiming,
    now: Date = new Date(),
): Promise<{ enqueued: number; skipped?: KnowledgeIndexEnqueueResult | { enqueued: false; reason: 'PARSER_NOT_CONFIGURED' } }> {
    const off = indexIsOn();
    if (off) return { enqueued: 0, skipped: off };
    const { deploymentParserRevision } = await import('@/lib/ai/parsing');
    if (deploymentParserRevision() === null) return { enqueued: 0, skipped: { enqueued: false, reason: 'PARSER_NOT_CONFIGURED' } };
    const ids = [...new Set(fileRecordIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    const delay = timing === 'parser-window' ? parserWindowDelayMs(now) : 0;
    let enqueued = 0;
    for (const sourceId of ids) {
        try {
            await enqueue(
                'knowledge-index',
                { tenantId: ctx.tenantId, sourceModel: 'FileRecord', sourceId, requestId: ctx.requestId },
                delay > 0 ? { delay } : undefined,
            );
            enqueued += 1;
        } catch (err) {
            logger.warn('knowledge_index.enqueue_failed', {
                component: 'knowledge-index',
                tenantId: ctx.tenantId,
                sourceModel: 'FileRecord',
                sourceId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { enqueued };
}
