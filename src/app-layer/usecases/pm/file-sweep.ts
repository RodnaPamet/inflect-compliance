/**
 * The files' quarter-hour sweep of one workspace (Islestone module A31a;
 * Islestone's `file-check-sweep`, `file-upload-expiry` and `file-removal` jobs,
 * sub-phases 4.4a and 4.4b, same licensor; its ADR 0017), run by the
 * `pm-file-sweep` job as the workspace's system user while `PM_FILES` is open:
 *
 *   1. checks nobody is running are queued again: an upload finished ten
 *      minutes ago that no check claimed, and a file whose next attempt (or a
 *      lapsed lease) is due;
 *   2. uploads older than 24 hours that nothing will finish are ended: their
 *      reservations returned, their chunks and a never-sent comment's files
 *      deleted, one counts-only `FILE_UPLOADS_EXPIRED`;
 *   3. the removal queue is drained: each row the trigger wrote for a deleted
 *      file names one object, deleted from the store that wrote it, then the
 *      row. A delete is idempotent; one that fails stays for the next run;
 *   4. the PDFs of completed checklist records that have none, or whose check
 *      could not finish, are queued, within a day of their completion (A32f);
 *   5. the temporary files that a stopped process left on the staging volume
 *      are deleted once they are as old as an upload may get (#6906). No row
 *      names them, nor whose they were, so the first workspace's sweep that
 *      comes by takes them all. The imports' watchdog asks for this too: an
 *      import leaves such files where `PM_FILES` is closed.
 */
import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

import { logEvent } from '@/app-layer/events/audit';
import { FILE_REMOVAL_PAGE, FILE_SWEEP_PAGE, FileRepository, type RemovalRow } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isTemporaryStagedName, uploadStagingRoot } from '@/lib/pm/files/config';
import { assertPmFileKey } from '@/lib/pm/files/keys';
import { release } from '@/lib/pm/files/limits';
import { configuredFileStore, deleteFileObject } from '@/lib/pm/files/storage';

import { queueDueRecordPdfs } from './checklist-record-pdf-queue';
import { usageAfterRemoval } from './file-check';
import { queueFileCheck, removeStagedUpload, UPLOAD_LIFETIME_MS } from './file-upload';

/** An upload finished this long ago that no check claimed is queued again. */
export const UNCLAIMED_AFTER_MS = 10 * 60 * 1000;
/** Pages one run takes of the expired uploads and of the removal queue; the next run goes on. */
const EXPIRY_PAGES = 20;
const REMOVAL_PAGES = 50;

export interface FileSweepOutcome {
    queued: number;
    expired: number;
    removed: number;
    /** Objects the store refused to delete; their rows stay for the next run. */
    kept: number;
    /** Checklist records' PDFs queued (A32f). */
    pdfs: number;
    /** Temporary files of a stopped process deleted from the staging volume, of whatever workspace (#6906). */
    leftovers: number;
}

export async function sweepWorkspaceFiles(ctx: RequestContext, now: Date = new Date()): Promise<FileSweepOutcome> {
    const due = await runInPmReadContext(ctx, (db) => FileRepository.checksDue(db, ctx, now, new Date(now.getTime() - UNCLAIMED_AFTER_MS)));
    for (const uploadId of due) await queueFileCheck(ctx.tenantId, uploadId);
    const expired = await expireUploads(ctx, now);
    const { removed, kept } = await drainRemovals(ctx);
    const pdfs = await queueDueRecordPdfs(ctx, now);
    const leftovers = await removeLeftovers(now);
    return { queued: due.length, expired, removed, kept, pdfs, leftovers };
}

/**
 * Delete the staging directory's own temporary files that nobody has written to for a day. Only a plain file, directly in
 * the directory, under a name the module gives such a file: `lstat` looks at a link itself, so none is followed. A file
 * that another sweep took first, or that will not go, is left to the next run.
 */
export async function removeLeftovers(now: Date = new Date()): Promise<number> {
    const root = uploadStagingRoot();
    const before = now.getTime() - UPLOAD_LIFETIME_MS;
    let removed = 0;
    const kept = (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn('a temporary file was not deleted from the staging volume', { component: 'pm-files', code: err.code });
    };
    const names = await readdir(/*turbopackIgnore: true*/ root).catch((err: NodeJS.ErrnoException) => {
        kept(err);
        return [];
    });
    for (const name of names.filter(isTemporaryStagedName)) {
        const file = path.join(/*turbopackIgnore: true*/ root, name);
        try {
            const stat = await lstat(file);
            if (!stat.isFile() || stat.mtimeMs > before) continue;
            await unlink(file);
            removed += 1;
        } catch (err) {
            kept(err as NodeJS.ErrnoException);
        }
    }
    return removed;
}

async function expireUploads(ctx: RequestContext, now: Date): Promise<number> {
    let expired = 0;
    let bytes = 0;
    for (let page = 0; page < EXPIRY_PAGES; page++) {
        // guardrail-allow: n+1 — a batched drain: each pass is one bounded read and its deletes, in its own transaction.
        const ended = await runInPmContext(ctx, async (db) => {
            let usage = await FileRepository.lockUsage(db, ctx);
            const uploads = await FileRepository.lockExpiredUploads(db, ctx, now);
            // A refused upload's reservation came back when it was refused.
            for (const u of uploads) if (!u.storedFileId && !u.failure) usage = release(usage, u.byteCount);
            // The uploads first: their files' deletes would cascade to them.
            await FileRepository.deleteUploads(db, ctx, uploads.map((u) => u.id));
            const files = await FileRepository.deleteUnattachedFiles(db, ctx, uploads.flatMap((u) => u.storedFileId ?? []));
            await FileRepository.setUsage(db, ctx, usageAfterRemoval(usage, files));
            return uploads;
        });
        for (const u of ended) {
            await removeStagedUpload(u.id);
            if (u.failure && !u.storedFileId) continue;
            expired += 1;
            bytes += Number(u.byteCount);
        }
        if (ended.length < FILE_SWEEP_PAGE) break;
    }
    if (expired > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'FILE_UPLOADS_EXPIRED',
                entityType: 'FileUpload',
                entityId: ctx.tenantId,
                details: `${expired} upload(s) expired`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: expired, model: 'FileUpload' },
                metadata: { uploads: expired, bytes },
            }),
        );
    }
    return expired;
}

/** Delete one page's objects; the ids whose object is gone. */
export async function deleteQueuedObjects(tenantId: string, rows: readonly RemovalRow[]): Promise<bigint[]> {
    const done: bigint[] = [];
    for (const row of rows) {
        try {
            assertPmFileKey(row.storageKey, tenantId);
            // guardrail-allow: n+1 — one object store call per queued object, at most a page of 200.
            await deleteFileObject(row.provider, row.storageKey);
            done.push(row.id);
        } catch (err) {
            logger.warn('a removed file was not deleted from the store; kept for the next run', { component: 'pm-files', removalId: String(row.id), error: err instanceof Error ? err.name : 'unknown' });
        }
    }
    return done;
}

async function drainRemovals(ctx: RequestContext): Promise<{ removed: number; kept: number }> {
    let removed = 0;
    if (!configuredFileStore()) return { removed, kept: 0 };
    for (let page = 0; page < REMOVAL_PAGES; page++) {
        // guardrail-allow: n+1 — a batched drain: each pass is one bounded read, its objects and one delete.
        const rows = await runInPmReadContext(ctx, (db) => FileRepository.removalPage(db, ctx.tenantId));
        const done = await deleteQueuedObjects(ctx.tenantId, rows);
        if (done.length > 0) removed += await runInPmContext(ctx, (db) => FileRepository.deleteRemovals(db, ctx.tenantId, done));
        // A row that cannot go now would be read again: leave the rest to the next run.
        if (done.length < rows.length) return { removed, kept: rows.length - done.length };
        if (rows.length < FILE_REMOVAL_PAGE) break;
    }
    return { removed, kept: 0 };
}
