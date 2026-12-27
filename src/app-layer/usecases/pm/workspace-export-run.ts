/**
 * Making an export of a workspace's whole project data (Islestone module 8.3a), run
 * by the job `pm-workspace-export`, and deleting its files after their week, run by
 * the nightly `pm-attachment-purge`. Asking for one and fetching it are in
 * `./workspace-export.ts`.
 *
 * **As whom.** Every page is read as the person who asked, resolved again at the
 * start and after each part: somebody who left the workspace, or lost `pm.export`,
 * is given nothing, and what was made for them so far is deleted.
 *
 * **In parts.** The pages of `./owner-export.ts` are gathered until a part is full
 * (`PART_BYTES`), then zipped, stored and recorded with where the next one begins.
 * So a worker holds one part in memory, whatever the workspace's size, and one that
 * stops goes on from the last part stored. Each page is read in a transaction of its
 * own, READ ONLY: an export is not one instant, and its manifest says when it was
 * begun and finished.
 *
 * **In turns.** A run stops after `RUN_MS` and asks for the next one, and a process
 * makes one export at a time, so a large workspace does not keep the others' jobs
 * waiting.
 *
 * **Once.** A run takes the export by raising its `runNumber`, and every write of it
 * names that number (`WorkspaceExportRepository`). Two runs at once: the one that was
 * taken over stops at its next write, and its bytes are deleted with the rest.
 */
import { logEvent } from '@/app-layer/events/audit';
import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { mayExportWorkspace } from '@/app-layer/policies/pm/export';
import { WorkspaceExportRepository, type ExportProgress, type StoredPart, type WorkspaceExportRow } from '@/app-layer/repositories/pm/WorkspaceExportRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { PM_EXPORTER, PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { ExportPart, PART_BYTES } from '@/lib/pm/export/archive';
import { MODELS_LEFT_OUT } from '@/lib/pm/export/left-out';
import { isWorkspaceExportOpen } from '@/lib/pm/export/switch';
import type { WorkspaceExportFailure } from '@/lib/pm/export/types';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';
import { assertTenantKey, buildTenantObjectKey } from '@/lib/storage';

import { readPmExportPage } from './owner-export';
import { EXPORT_KEPT_MS, queueWorkspaceExport } from './workspace-export';

const JOB = 'pm-workspace-export';
const MINUTE_MS = 60_000;

/** The rows of one page. */
const PAGE_ROWS = 200;
/** A run asks for the next one once it has gone on this long, at the end of a part. */
const RUN_MS = 3 * MINUTE_MS;
/** How often a run says it is alive while it gathers a part. */
const SIGN_MS = MINUTE_MS;
/** A run that gave no sign of life for this long is taken over. */
const SILENT_MS = 30 * MINUTE_MS;
/** An export that waits this long for its job lost it. */
const WAITS_MS = 10 * MINUTE_MS;
/** Runs in a row that stored nothing, before the export has failed. */
const RUNS_WITHOUT_PART = 5;
/** An export that is not finished after this long never will be. */
const OVERDUE_MS = 2 * 24 * 60 * MINUTE_MS;
/** A zip is smaller than its text; this only stops one that is not what it should be. */
const PART_MAX_BYTES = 2 * PART_BYTES;

export type ExportRunOutcome = { outcome: 'READY'; parts: number; records: number } | { outcome: 'GOES_ON' | 'BUSY' | 'CLOSED' | 'NOT_WAITING' | 'TAKEN_OVER' } | { outcome: 'FAILED'; failure: WorkspaceExportFailure };

/** One export at a time in one process: each holds a part in memory. */
let making = false;

/** The clock and the bounds, which the tests set. */
export interface ExportRunOptions {
    now?: () => Date;
    partBytes?: number;
    pageRows?: number;
    runMs?: number;
}

export async function runWorkspaceExport(tenantId: string, exportId: string, options: ExportRunOptions = {}): Promise<ExportRunOutcome> {
    if (!isWorkspaceExportOpen()) return { outcome: 'CLOSED' };
    if (making) {
        await queueWorkspaceExport(tenantId, exportId, MINUTE_MS);
        return { outcome: 'BUSY' };
    }
    making = true;
    try {
        return await makeExport(tenantId, exportId, { now: () => new Date(), partBytes: PART_BYTES, pageRows: PAGE_ROWS, runMs: RUN_MS, ...options });
    } finally {
        making = false;
    }
}

async function makeExport(tenantId: string, exportId: string, { now, partBytes, pageRows, runMs }: Required<ExportRunOptions>): Promise<ExportRunOutcome> {
    const system = await buildTenantSystemJobContext({ tenantId, job: JOB, discriminator: exportId });
    const begun = now();
    const row = await runInPmContext(system, (db) => WorkspaceExportRepository.claim(db, system, exportId, begun, new Date(begun.getTime() - SILENT_MS)));
    if (!row) return { outcome: 'NOT_WAITING' };
    if (row.runsWithoutPart > RUNS_WITHOUT_PART) return failed(system, row, 'GAVE_UP', now());

    const run = { id: row.id, runNumber: row.runNumber };
    const at: ExportProgress = { nextKind: row.nextKind, nextCursor: row.nextCursor, rowCounts: { ...row.rowCounts }, parts: [...row.parts] };
    try {
        for (;;) {
            const reader = await resolveMemberContext({ tenantId, userId: row.requestedByUserId, job: JOB, discriminator: exportId });
            if (!reader || !mayExportWorkspace(reader)) return await failed(system, row, 'NOT_ALLOWED', now());
            // guardrail-allow: n+1 — a drain: each page is one bounded read in its own transaction.
            const part = await gatherPart(system, reader, run, at, { now, partBytes, pageRows });
            if (!part) return { outcome: 'TAKEN_OVER' };
            const last = at.nextKind === null;
            if (last) part.addManifest(manifestOf(row, at, part, now()));
            if (!(await storePart(system, run, at, part, last, now))) return { outcome: 'TAKEN_OVER' };
            if (last) return { outcome: 'READY', parts: part.number, records: recordsOf(at) };
            if (!isWorkspaceExportOpen()) return { outcome: 'CLOSED' };
            if (now().getTime() - begun.getTime() >= runMs) {
                await letGo(system, run, now());
                await queueWorkspaceExport(tenantId, exportId);
                return { outcome: 'GOES_ON' };
            }
        }
    } catch (error) {
        // Waiting again, so the job's own next try, or the quarter hour, goes on from the last part.
        await letGo(system, run, now());
        throw error;
    }
}

const letGo = (ctx: RequestContext, run: { id: string; runNumber: number }, now: Date) => runInPmContext(ctx, (db) => WorkspaceExportRepository.progress(db, ctx, run, { status: 'QUEUED', progressedAt: now }));

/** The next part's rows, and where the one after it begins (`at.nextKind` is null after the last kind); null when another run took the export over. */
async function gatherPart(system: RequestContext, reader: RequestContext, run: { id: string; runNumber: number }, at: ExportProgress, { now, partBytes, pageRows }: Pick<Required<ExportRunOptions>, 'now' | 'partBytes' | 'pageRows'>): Promise<ExportPart | null> {
    const part = new ExportPart(at.parts.filter((p) => p.number !== null).length + 1);
    const scope = { tenantId: reader.tenantId, userId: reader.userId };
    let index = at.nextKind === null ? 0 : (PM_EXPORT_KINDS as readonly string[]).indexOf(at.nextKind);
    // Begun by a release with a kind this one does not have.
    if (index < 0) throw internal(`Unknown PM export kind: ${at.nextKind}`);
    let cursor = at.nextCursor;
    let sign = now().getTime();
    while (index < PM_EXPORT_KINDS.length && part.size < partBytes) {
        const kind = PM_EXPORT_KINDS[index]!;
        const after = cursor;
        // guardrail-allow: n+1 — a drain: each page is one bounded read in its own transaction.
        const page = await runInPmReadContext(reader, (db) => readPmExportPage(db, scope, kind, after, pageRows));
        part.add(kind, page.rows);
        at.rowCounts[kind] = (at.rowCounts[kind] ?? 0) + page.rows.length;
        cursor = page.nextCursor;
        if (cursor === null) index += 1;
        const clock = now();
        if (clock.getTime() - sign >= SIGN_MS) {
            sign = clock.getTime();
            if (!(await runInPmContext(system, (db) => WorkspaceExportRepository.progress(db, system, run, { progressedAt: clock })))) return null;
        }
    }
    at.nextKind = PM_EXPORT_KINDS[index] ?? null;
    at.nextCursor = cursor;
    return part;
}

/**
 * Name the part, write its bytes, record it: false when another run took the export
 * over. The last part and the export's being ready commit together, so no run finds an
 * export that has all its parts and begins it again.
 */
async function storePart(system: RequestContext, run: { id: string; runNumber: number }, at: ExportProgress, part: ExportPart, last: boolean, now: () => Date): Promise<boolean> {
    const store = configuredFileStore();
    if (!store) throw internal('No file store is configured for a workspace export');
    const bytes = await part.zip(now());
    const named: StoredPart = { number: null, provider: store, key: buildTenantObjectKey(system.tenantId, 'exports', `islestone-export-${part.number}.zip`), byteCount: bytes.byteLength, sha256: null, files: part.names };
    const parts = [...at.parts, named];
    if (!(await runInPmContext(system, (db) => WorkspaceExportRepository.namePart(db, system, run, parts, now())))) return false;
    const written = await providerOf(store).write(named.key, bytes, { mimeType: 'application/zip', maxSizeBytes: PART_MAX_BYTES });
    at.parts = [...at.parts, { ...named, number: part.number, byteCount: written.sizeBytes, sha256: written.sha256 }];
    const kept = await runInPmContext(system, async (db) => {
        if (!(await WorkspaceExportRepository.storePart(db, system, run, at, now()))) return false;
        if (last) await finish(db, system, run, at, now());
        return true;
    });
    // Ended or taken over while the bytes were on their way: the row may have been cleared since, and nothing would name them.
    if (!kept) await deletePart(system, run.id, named);
    return kept;
}

/** Delete one part's bytes, from the store that keeps them; true also when there were none. */
async function deletePart(system: RequestContext, exportId: string, part: Pick<StoredPart, 'key' | 'provider'>): Promise<boolean> {
    try {
        assertTenantKey(part.key, system.tenantId);
        await providerOf(part.provider).delete(part.key);
        return true;
    } catch (error) {
        logger.warn('a file of a workspace export was not deleted from the store; the next night tries again', { component: 'pm-export', tenantId: system.tenantId, exportId, error: error instanceof Error ? error.name : 'unknown' });
        return false;
    }
}

const recordsOf = (at: ExportProgress): number => Object.values(at.rowCounts).reduce((sum, n) => sum + n, 0);

async function finish(db: PrismaTx, system: RequestContext, run: { id: string; runNumber: number }, at: ExportProgress, now: Date): Promise<void> {
    const parts = at.parts.filter((p) => p.number !== null);
    await WorkspaceExportRepository.progress(db, system, run, { status: 'READY', finishedAt: now, progressedAt: now });
    await logEvent(db, system, {
        action: 'WORKSPACE_EXPORT_MADE',
        entityType: 'WorkspaceExport',
        entityId: run.id,
        details: `Made an export of all project data in ${parts.length} file(s)`,
        detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: recordsOf(at), model: 'WorkspaceExport' },
        metadata: { contract: PM_EXPORTER.contract, rowCounts: at.rowCounts, parts: parts.map((p) => ({ number: p.number, byteCount: p.byteCount, sha256: p.sha256 })) },
    });
}

/** What the export says of itself, in its last file. */
function manifestOf(row: WorkspaceExportRow, at: ExportProgress, last: ExportPart, finishedAt: Date): Record<string, unknown> {
    const files = [...at.parts.filter((p) => p.number !== null).flatMap((p) => p.files), ...last.names];
    return {
        contract: PM_EXPORTER.contract,
        exportId: row.id,
        askedForAt: row.requestedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        note: 'Read page by page between these two times, so a record changed in between is as it was when its page was read. Each file holds one JSON object a line. A file named with a dot and a number belongs to the zip of that number.',
        zips: last.number,
        kinds: PM_EXPORT_KINDS.map((kind) => ({ kind, records: at.rowCounts[kind] ?? 0, files: files.filter((name) => name.startsWith(`${kind}.`)) })),
        fileAddresses: "The bytes of the workspace's files are not in the export. An `address` in `files` is under this workspace's API address, asks for a sign-in, and answers with a link that lives five minutes.",
        leftOut: MODELS_LEFT_OUT,
    };
}

/** End an export without files, and delete those made so far. */
async function failed(system: RequestContext, row: Pick<WorkspaceExportRow, 'id'>, failure: WorkspaceExportFailure, now: Date): Promise<ExportRunOutcome> {
    const ended = await runInPmContext(system, async (db) => {
        if (!(await WorkspaceExportRepository.fail(db, system, row.id, failure, now))) return null;
        await logEvent(db, system, {
            action: 'WORKSPACE_EXPORT_FAILED',
            entityType: 'WorkspaceExport',
            entityId: row.id,
            details: 'An export of all project data was not made',
            detailsJson: { category: 'data_lifecycle', operation: 'exported', model: 'WorkspaceExport', reason: failure },
        });
        return WorkspaceExportRepository.read(db, system, row.id);
    });
    if (ended) await removeFiles(system, ended, now);
    return { outcome: 'FAILED', failure };
}

/** Delete an export's bytes, then say so on its row. False when some may still be there: the next night asks again. */
async function removeFiles(system: RequestContext, row: WorkspaceExportRow, now: Date): Promise<boolean> {
    let gone = true;
    for (const part of row.parts) {
        const deleted = await deletePart(system, row.id, part);
        gone = gone && deleted;
    }
    if (!gone) return false;
    return runInPmContext(system, async (db) => {
        if (!(await WorkspaceExportRepository.removed(db, system, row, now))) return false;
        if (row.parts.length > 0) {
            await logEvent(db, system, {
                action: 'WORKSPACE_EXPORT_REMOVED',
                entityType: 'WorkspaceExport',
                entityId: row.id,
                details: `Deleted the ${row.parts.length} file(s) of an export of all project data`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: row.parts.length, model: 'WorkspaceExport' },
            });
        }
        return true;
    });
}

/** The quarter hour's run: ask again for the exports whose job was lost, or whose worker stopped. */
export async function requeueForgottenExports(ctx: RequestContext, now: Date = new Date()): Promise<{ asked: number }> {
    if (!isWorkspaceExportOpen()) return { asked: 0 };
    const forgotten = await runInPmReadContext(ctx, (db) => WorkspaceExportRepository.forgotten(db, ctx, new Date(now.getTime() - WAITS_MS), new Date(now.getTime() - SILENT_MS)));
    // guardrail-allow: n+1 — at most five, and an export is one a workspace.
    for (const row of forgotten) await queueWorkspaceExport(ctx.tenantId, row.id);
    return { asked: forgotten.length };
}

/**
 * The night's part: end the exports that will never be finished, and delete the files
 * of every export whose week is over or that failed. It asks no switch: a deployment
 * that closed exports still deletes what it made.
 */
export async function removeExpiredExports(ctx: RequestContext, now: Date = new Date()): Promise<{ exports: number; left: number }> {
    const { overdue, expired } = await runInPmReadContext(ctx, async (db) => ({
        overdue: await WorkspaceExportRepository.overdue(db, ctx, new Date(now.getTime() - OVERDUE_MS)),
        expired: await WorkspaceExportRepository.toRemove(db, ctx, new Date(now.getTime() - EXPORT_KEPT_MS), 50),
    }));
    for (const row of overdue) await failed(ctx, row, 'STOPPED', now);
    let removed = 0;
    for (const row of expired) if (await removeFiles(ctx, row, now)) removed += 1;
    return { exports: removed, left: expired.length - removed };
}
