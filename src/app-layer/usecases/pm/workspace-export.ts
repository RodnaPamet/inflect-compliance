/**
 * "Export everything" (Islestone module 8.3a; the plan's 4.5): asking for a
 * workspace's whole project data as files, seeing how far it is, and fetching them.
 * The files are made by the job `pm-workspace-export` (`./workspace-export-run.ts`)
 * from the pages the Platform's owner export reads too (`./owner-export.ts`).
 *
 * - **Who**: the module's Owners, signed in (`policies/pm/export.ts`), while the
 *   deployment lets exports out (`PM_WORKSPACE_EXPORT`).
 * - **How often**: one a day for a workspace, one at a time. One that failed gives no
 *   files, so it does not count, but nobody may ask more than three times a day.
 * - **Where**: the Platform's store, under the workspace's own prefix and the domain
 *   `exports`. An address there is in no answer and no log: a part is fetched through
 *   the app, which asks the key again and then answers with the store's own link of
 *   five minutes, or streams the bytes where the store has no links.
 * - **How long**: seven days, the Platform's own time for an export of a person's data
 *   (`DSAR_EXPORT_TTL_DAYS`); then the nightly job deletes the files.
 * - **Audited**: asked for, made or not made, every fetch, and the deletion; by
 *   counts, never a record's content.
 */
import { Prisma } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { assertCanExportWorkspace } from '@/app-layer/policies/pm/export';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { WorkspaceExportRepository, type WorkspaceExportRow } from '@/app-layer/repositories/pm/WorkspaceExportRepository';
import type { RequestContext } from '@/app-layer/types';
import { DSAR_EXPORT_TTL_DAYS } from '@/lib/dsar';
import { ConflictError, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { exportFileName } from '@/lib/pm/export/archive';
import { isWorkspaceExportOpen } from '@/lib/pm/export/switch';
import type { WorkspaceExportData, WorkspaceExportFailure, WorkspaceExportsData } from '@/lib/pm/export/types';
import type { FileRead } from '@/lib/pm/files/http';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';
import { assertTenantKey } from '@/lib/storage';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

import { storageOff } from './file-upload';

const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPORT_KEPT_MS = DSAR_EXPORT_TTL_DAYS * DAY_MS;
/** How many exports the page shows, and how often one may be asked for in a day, failed ones among them. */
const SHOWN = 10;
const ASKS_A_DAY = 3;

/** A deployment that lets no export out has none: the answer of an unknown address. */
function assertOpen(): void {
    if (!isWorkspaceExportOpen()) throw notFound('Not Found');
}

/** The files of an export can be fetched: it is ready, its week is not over, and they were not deleted. */
export const isThere = (row: Pick<WorkspaceExportRow, 'status' | 'finishedAt' | 'removedAt'>, now: Date): boolean =>
    row.status === 'READY' && row.removedAt === null && row.finishedAt !== null && now.getTime() - row.finishedAt.getTime() < EXPORT_KEPT_MS;

/** Why no export may be asked for now, and from when it may be again. */
function waitOf(latest: readonly WorkspaceExportRow[], now: Date): WorkspaceExportsData['wait'] {
    if (latest.some((row) => row.finishedAt === null)) return { reason: 'UNDER_WAY', until: null };
    const today = latest.filter((row) => now.getTime() - row.requestedAt.getTime() < DAY_MS);
    const made = today.find((row) => row.status !== 'FAILED');
    const counts = made ?? (today.length >= ASKS_A_DAY ? today[ASKS_A_DAY - 1] : undefined);
    return counts ? { reason: 'DAILY', until: new Date(counts.requestedAt.getTime() + DAY_MS).toISOString() } : null;
}

function dataOf(row: WorkspaceExportRow, name: string | null, now: Date): WorkspaceExportData {
    const there = isThere(row, now);
    return {
        id: row.id,
        // Its week is over though the night has not deleted the files yet.
        status: row.status === 'READY' && !there ? 'EXPIRED' : row.status,
        requestedByName: name,
        requestedAt: row.requestedAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null,
        keptUntil: there ? new Date(row.finishedAt!.getTime() + EXPORT_KEPT_MS).toISOString() : null,
        failure: row.failureCode as WorkspaceExportFailure | null,
        records: Object.values(row.rowCounts).reduce((sum, n) => sum + n, 0),
        parts: there ? row.parts.flatMap((p) => (p.number === null ? [] : [{ number: p.number, byteCount: p.byteCount }])) : [],
    };
}

/** The workspace's last exports, and whether another may be asked for. */
export async function listWorkspaceExports(ctx: RequestContext, now: Date = new Date()): Promise<WorkspaceExportsData> {
    assertOpen();
    await assertCanExportWorkspace(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const rows = await WorkspaceExportRepository.latest(db, ctx, SHOWN);
        const people = await PmMemberRepository.partiesOf(db, ctx, rows.map((r) => r.requestedByUserId));
        return { exports: rows.map((r) => dataOf(r, people.get(r.requestedByUserId)?.name ?? null, now)), wait: waitOf(rows, now), keptDays: DSAR_EXPORT_TTL_DAYS };
    });
}

/** Ask for an export of everything. It is made in the background. */
export async function requestWorkspaceExport(ctx: RequestContext, now: Date = new Date()): Promise<{ id: string }> {
    assertOpen();
    await assertCanExportWorkspace(ctx);
    if (!configuredFileStore()) throw storageOff();
    const id = await runInPmContext(ctx, async (db) => {
        const wait = waitOf(await WorkspaceExportRepository.latest(db, ctx, SHOWN), now);
        if (wait?.reason === 'UNDER_WAY') throw underWay();
        if (wait) throw new ConflictError('An export can be asked for once a day. Try again later.', { reason: 'EXPORT_DAILY', until: wait.until });
        const row = await WorkspaceExportRepository.create(db, ctx, ctx.userId, now);
        await logEvent(db, ctx, {
            action: 'WORKSPACE_EXPORT_REQUESTED',
            entityType: 'WorkspaceExport',
            entityId: row.id,
            details: 'Asked for an export of all project data',
            detailsJson: { category: 'data_lifecycle', operation: 'exported', model: 'WorkspaceExport', reason: 'requested' },
        });
        return row.id;
    }).catch((error: unknown) => {
        // Two at once: the index `WorkspaceExport_one_under_way` admits the first.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw underWay();
        throw error;
    });
    await queueWorkspaceExport(ctx.tenantId, id);
    return { id };
}

const underWay = () => new ConflictError('An export is already being made.', { reason: 'EXPORT_UNDER_WAY' });

/** Ask the worker to go on with an export. Never throws: the job's own quarter-hour run asks again. */
export async function queueWorkspaceExport(tenantId: string, exportId: string, delay = 0): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-workspace-export', { tenantId, exportId }, delay > 0 ? { delay } : undefined);
    } catch (error) {
        logger.warn('a workspace export could not be queued; the next quarter hour asks again', { component: 'pm-export', tenantId, exportId, err: error instanceof Error ? error : new Error(String(error)) });
    }
}

/** Fetch one file of an export, recorded before it is handed out. */
export async function readWorkspaceExportPart(ctx: RequestContext, exportId: string, number: number, now: Date = new Date()): Promise<FileRead> {
    assertOpen();
    await assertCanExportWorkspace(ctx, exportId);
    const { row, part } = await runInPmContext(ctx, async (db) => {
        const found = await WorkspaceExportRepository.read(db, ctx, exportId);
        const named = found && isThere(found, now) ? found.parts.find((p) => p.number === number) : undefined;
        if (!found || !named) throw notFound('This export is not there any more. Ask for a new one.', { reason: 'EXPORT_NOT_THERE' });
        assertTenantKey(named.key, ctx.tenantId);
        await logEvent(db, ctx, {
            action: 'WORKSPACE_EXPORT_DOWNLOADED',
            entityType: 'WorkspaceExport',
            entityId: found.id,
            details: 'Downloaded a file of an export of all project data',
            detailsJson: { category: 'access', event: 'workspace_export_downloaded' },
            metadata: { part: number, parts: found.parts.filter((p) => p.number !== null).length, byteCount: named.byteCount },
        });
        return { row: found, part: named };
    });
    const fileName = exportFileName(row.requestedAt, number);
    const provider = providerOf(part.provider);
    if (part.provider === 'S3') return { kind: 'link', url: await provider.createSignedDownloadUrl(part.key, { expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS, downloadFilename: fileName }) };
    return { kind: 'stream', body: provider.readStream(part.key), contentType: 'application/zip', byteCount: part.byteCount, fileName, disposition: 'attachment' };
}
