/**
 * Index the sources a tenant stored BEFORE the knowledge index was turned on
 * (vector store Phase 2, `docs/ai-architecture/weaviate.md`).
 *
 * The index is fed by write paths: approving a policy version or storing an
 * evidence file enqueues `knowledge-index` for that row. A row written while
 * the index was off was never enqueued, and nothing revisits it, so a tenant
 * that turns the index on searches only what it stores afterwards. This finds
 * those rows and enqueues the SAME job the write paths enqueue. It indexes
 * nothing itself.
 *
 * What it reads, per tenant: the ids of approved versions of live policies,
 * the ids of files a live, unarchived evidence record holds, and which of
 * those already have a chunk. It reads no text and no file bytes.
 *
 * What it decides: only "this row has no chunk yet". Whether a row belongs in
 * the index (approved, CLEAN, not replaced, ...) is the job's decision, read
 * again from the row by `KNOWLEDGE_SOURCES`; a candidate the job finds not
 * indexable is a labelled skip there, never an error here. A source whose
 * text yields no chunk (an empty document) stays a candidate and is offered
 * again by a later run, which the job answers the same way.
 *
 * Files are enqueued for the nightly parser window, as a new upload is, since
 * the parsing service runs only then. Policy versions run at once.
 *
 * Bounded: at most `BACKFILL_MAX_PER_SOURCE` rows of each source per run. One
 * past the cap is read so that truncation is a fact the result states
 * (`truncated`), never a silent stop; running it again continues, because the
 * rows the first run indexed are no longer candidates.
 *
 * @module app-layer/services/knowledge-backfill
 */
import { runInTenantContext } from '@/lib/db/rls-middleware';
import {
    enqueueKnowledgeIndex,
    enqueueKnowledgeIndexForFiles,
    type KnowledgeIndexEnqueueResult,
} from '../jobs/knowledge-index-enqueue';
import { indexContext } from './knowledge-index';
import type { KnowledgeSourceModel } from './knowledge-sources';

/** The most rows of one source a single run offers the index. */
export const BACKFILL_MAX_PER_SOURCE = 500;

export interface KnowledgeBackfillPlan {
    /** Approved versions of live policies with no chunk. */
    readonly policyVersionIds: readonly string[];
    /** Files a live evidence record holds, with no chunk. */
    readonly fileRecordIds: readonly string[];
    /** Rows of each source that already have a chunk and are left alone. */
    readonly alreadyIndexed: { readonly policyVersions: number; readonly files: number };
    /** A source had more rows than the cap; run again after this run's jobs finish. */
    readonly truncated: { readonly policyVersions: boolean; readonly files: boolean };
}

export type KnowledgeBackfillResult =
    | { readonly outcome: 'PLANNED'; readonly plan: KnowledgeBackfillPlan }
    | {
          readonly outcome: 'ENQUEUED';
          readonly plan: KnowledgeBackfillPlan;
          readonly enqueued: { readonly policyVersions: number; readonly files: number };
      }
    | {
          readonly outcome: 'REFUSED';
          readonly reason: Extract<KnowledgeIndexEnqueueResult, { enqueued: false }>['reason'] | 'PARSER_NOT_CONFIGURED';
          readonly plan: KnowledgeBackfillPlan;
          /** What was enqueued before the refusal (policy versions need no parser, files do). */
          readonly enqueued: { readonly policyVersions: number; readonly files: number };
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

/** What a run would enqueue for this tenant. Reads ids only; writes nothing. */
export async function planKnowledgeBackfill(tenantId: string): Promise<KnowledgeBackfillPlan> {
    const ctx = indexContext(tenantId);
    const cap = BACKFILL_MAX_PER_SOURCE;
    const [approvals, evidence] = await runInTenantContext(ctx, async (db) => {
        const a = await db.policyApproval.findMany({
            where: { tenantId, status: 'APPROVED', policy: { deletedAt: null } },
            select: { policyVersionId: true },
            distinct: ['policyVersionId'],
            orderBy: { policyVersionId: 'asc' },
            take: cap + 1,
        });
        const e = await db.evidence.findMany({
            where: { tenantId, deletedAt: null, isArchived: false, fileRecordId: { not: null } },
            select: { fileRecordId: true },
            distinct: ['fileRecordId'],
            orderBy: { fileRecordId: 'asc' },
            take: cap + 1,
        });
        return [a, e] as const;
    });
    const versionIds = approvals.map((r) => r.policyVersionId).slice(0, cap);
    const fileIds = evidence
        .map((r) => r.fileRecordId)
        .filter((id): id is string => typeof id === 'string')
        .slice(0, cap);
    const [indexedVersions, indexedFiles] = await Promise.all([
        indexedAmong(tenantId, 'PolicyVersion', versionIds),
        indexedAmong(tenantId, 'FileRecord', fileIds),
    ]);
    return {
        policyVersionIds: versionIds.filter((id) => !indexedVersions.has(id)),
        fileRecordIds: fileIds.filter((id) => !indexedFiles.has(id)),
        alreadyIndexed: { policyVersions: indexedVersions.size, files: indexedFiles.size },
        truncated: { policyVersions: approvals.length > cap, files: evidence.length > cap },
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
    for (const sourceId of plan.policyVersionIds) {
        const r = await enqueueKnowledgeIndex({ tenantId: input.tenantId, sourceModel: 'PolicyVersion', sourceId });
        if (r.enqueued) policyVersions += 1;
        // The switches are deployment-wide: the first refusal is every row's.
        else if (r.reason !== 'QUEUE_ERROR') return { outcome: 'REFUSED', reason: r.reason, plan, enqueued: { policyVersions, files: 0 } };
    }
    const files = await enqueueKnowledgeIndexForFiles({ tenantId: input.tenantId }, plan.fileRecordIds, 'parser-window', input.now);
    if (files.skipped && !files.skipped.enqueued) {
        return { outcome: 'REFUSED', reason: files.skipped.reason, plan, enqueued: { policyVersions, files: 0 } };
    }
    return { outcome: 'ENQUEUED', plan, enqueued: { policyVersions, files: files.enqueued } };
}
