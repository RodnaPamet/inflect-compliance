/**
 * What the queue remembers about the files the knowledge index does not hold
 * (document parsing, `docs/ai-architecture/ragflow.md`): for each one, whether
 * a run is waiting for the parser window, how its last failed run ended, or
 * that nothing is on record. The backfill prints it beside its counts, so
 * "one PDF is not indexed" comes with a reason before anybody retries it.
 *
 * It reads the queue and the files' media types, and writes nothing. It
 * returns CODES: a run's stored message is repeated only through
 * `knowledgeIndexFailureLabel`, which passes the job's own outcome and codes
 * and turns anything else into `UNNAMED`. No file name, id or size leaves it.
 *
 * What it cannot say: BullMQ keeps a bounded number of failed jobs, across
 * every job name in the queue, and trims the set to the FAILING job's own
 * `removeOnFail` (`jobs/types.ts`, some as low as 50) each time one fails. So
 * an older failure can be gone, and a run that SUCCEEDED without storing a
 * chunk (a file that is no longer indexable) is not a failure at all. Both
 * read `NONE_ON_RECORD`, which is not "never tried".
 *
 * @module app-layer/services/knowledge-index-last-runs
 */
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { knowledgeIndexFailureLabel } from '@/lib/knowledge/index-outcome';
import { getQueue } from '../jobs/queue';
import { indexContext } from './knowledge-index';

/**
 * The most jobs of one state read: the largest `removeOnFail` any job declares
 * (`jobs/types.ts`), so this is the whole failed set and not a page of it.
 */
export const LAST_RUN_JOBS_READ = 2000;

/** A run that has not ended yet: waiting for the window, for a retry or a worker, or running. */
const PENDING_STATES = ['delayed', 'waiting', 'prioritized', 'active'] as const;

export interface KnowledgeIndexRunRecord {
    /** `QUEUED`, or the last failed run's outcome and codes. */
    readonly lastRun: string;
    /** The UTC day the failed run ended; null for a queued one. */
    readonly day: string | null;
}

/** Keyed by {@link runKey}. */
export type KnowledgeIndexRunRecords = ReadonlyMap<string, KnowledgeIndexRunRecord>;

export const runKey = (tenantId: string, fileRecordId: string): string => `${tenantId}/${fileRecordId}`;

/** The slice of a BullMQ job this reads. */
interface QueuedJob {
    readonly name: string;
    readonly data?: { readonly tenantId?: unknown; readonly sourceModel?: unknown; readonly sourceId?: unknown };
    readonly failedReason?: string;
    readonly finishedOn?: number;
}

/** The key of a `knowledge-index` run of a file, or null for any other job. */
function fileRunKey(job: QueuedJob | undefined): string | null {
    if (job?.name !== 'knowledge-index' || job.data?.sourceModel !== 'FileRecord') return null;
    const { tenantId, sourceId } = job.data;
    return typeof tenantId === 'string' && typeof sourceId === 'string' ? runKey(tenantId, sourceId) : null;
}

/** Every file's newest failed run and every file with a run still to come, across tenants. One read of the queue. */
export async function readKnowledgeIndexRunRecords(): Promise<KnowledgeIndexRunRecords> {
    const queue = getQueue();
    const records = new Map<string, KnowledgeIndexRunRecord & { at: number }>();
    for (const job of (await queue.getJobs(['failed'], 0, LAST_RUN_JOBS_READ - 1)) as QueuedJob[]) {
        const key = fileRunKey(job);
        if (key === null) continue;
        const at = job.finishedOn ?? 0;
        if ((records.get(key)?.at ?? -1) >= at) continue;
        records.set(key, {
            at,
            lastRun: knowledgeIndexFailureLabel(job.failedReason),
            day: at > 0 ? new Date(at).toISOString().slice(0, 10) : null,
        });
    }
    // Read after the failed set and written over it: a file that failed before
    // and is queued again now is waiting, not refused.
    for (const job of (await queue.getJobs([...PENDING_STATES], 0, LAST_RUN_JOBS_READ - 1)) as QueuedJob[]) {
        const key = fileRunKey(job);
        if (key !== null) records.set(key, { at: Number.MAX_SAFE_INTEGER, lastRun: 'QUEUED', day: null });
    }
    return records;
}

/** Files that share a kind, a last run and its day. */
export interface UnindexedFiles {
    readonly kind: 'pdf' | 'other';
    readonly lastRun: string;
    readonly day: string | null;
    readonly files: number;
}

/** Add up rows that agree in everything but the count; PDFs first, then by last run and day. */
export function mergeUnindexedFiles(rows: readonly UnindexedFiles[]): UnindexedFiles[] {
    const merged = new Map<string, UnindexedFiles>();
    for (const row of rows) {
        const key = JSON.stringify([row.kind === 'pdf' ? 0 : 1, row.lastRun, row.day]);
        merged.set(key, { ...row, files: (merged.get(key)?.files ?? 0) + row.files });
    }
    return [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
}

/** The files of one tenant the index does not hold, grouped by kind and last run. */
export async function describeUnindexedFiles(
    tenantId: string,
    fileRecordIds: readonly string[],
    records: KnowledgeIndexRunRecords,
): Promise<UnindexedFiles[]> {
    if (fileRecordIds.length === 0) return [];
    const pdfs = await runInTenantContext(indexContext(tenantId), (db) =>
        db.fileRecord.findMany({
            where: { tenantId, id: { in: [...fileRecordIds] }, mimeType: 'application/pdf' },
            select: { id: true },
            take: fileRecordIds.length,
        }),
    );
    const pdfIds = new Set(pdfs.map((f) => f.id));
    return mergeUnindexedFiles(
        fileRecordIds.map((id) => {
            const record = records.get(runKey(tenantId, id));
            return {
                kind: pdfIds.has(id) ? ('pdf' as const) : ('other' as const),
                lastRun: record?.lastRun ?? 'NONE_ON_RECORD',
                day: record?.day ?? null,
                files: 1,
            };
        }),
    );
}
