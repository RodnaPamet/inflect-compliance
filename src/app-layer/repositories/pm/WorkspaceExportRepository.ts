/**
 * The exports of a whole workspace (Islestone module 8.3a). Every query filters by
 * `tenantId` (row-level security scopes it too); `app_user` holds no DELETE.
 *
 * - One export of a workspace is under way at a time: the partial unique index
 *   `WorkspaceExport_one_under_way` refuses a second.
 * - A run takes an export by a conditional update that raises `runNumber`, and
 *   everything it writes afterwards names that number: a run another one took over
 *   changes nothing more.
 * - A part is named on the row before its bytes are written, so they are found and
 *   deleted whatever happens in between.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { WorkspaceExportFailure } from '@/lib/pm/export/types';

type Ctx = Pick<RequestContext, 'tenantId'>;

const PartSchema = z.object({
    /** Its place among the parts, from 1; NULL until its bytes are stored. */
    number: z.number().int().min(1).nullable(),
    provider: z.enum(['LOCAL', 'S3']),
    key: z.string().min(1),
    byteCount: z.number().int().min(0),
    sha256: z.string().nullable(),
    files: z.array(z.string()),
});
export type StoredPart = z.infer<typeof PartSchema>;

const CountsSchema = z.record(z.string(), z.number().int().min(0));

const select = {
    id: true,
    status: true,
    requestedByUserId: true,
    requestedAt: true,
    progressedAt: true,
    finishedAt: true,
    runNumber: true,
    runsWithoutPart: true,
    nextKind: true,
    nextCursor: true,
    rowCountsJson: true,
    partsJson: true,
    failureCode: true,
    removedAt: true,
} satisfies Prisma.WorkspaceExportSelect;

type Stored = Prisma.WorkspaceExportGetPayload<{ select: typeof select }>;
export type WorkspaceExportRow = Omit<Stored, 'rowCountsJson' | 'partsJson'> & { rowCounts: Record<string, number>; parts: StoredPart[] };

const rowOf = ({ rowCountsJson, partsJson, ...row }: Stored): WorkspaceExportRow => ({
    ...row,
    rowCounts: CountsSchema.parse(rowCountsJson),
    parts: z.array(PartSchema).parse(partsJson),
});

/** Where a run has got to. */
export interface ExportProgress {
    nextKind: string | null;
    nextCursor: string | null;
    rowCounts: Record<string, number>;
    parts: StoredPart[];
}

export const WorkspaceExportRepository = {
    async create(db: PrismaTx, ctx: Ctx, userId: string, now: Date): Promise<WorkspaceExportRow> {
        return rowOf(await db.workspaceExport.create({ data: { tenantId: ctx.tenantId, requestedByUserId: userId, requestedAt: now, progressedAt: now }, select }));
    },

    /** The last asked for first. */
    async latest(db: PrismaTx, ctx: Ctx, take: number): Promise<WorkspaceExportRow[]> {
        return (await db.workspaceExport.findMany({ where: { tenantId: ctx.tenantId }, select, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], take })).map(rowOf);
    },

    async read(db: PrismaTx, ctx: Ctx, id: string): Promise<WorkspaceExportRow | null> {
        const row = await db.workspaceExport.findFirst({ where: { tenantId: ctx.tenantId, id }, select });
        return row ? rowOf(row) : null;
    },

    /** Take an export for one run: one that waits, or whose run gave no sign of life since `silentSince`. Null when somebody else has it, or it is finished. */
    async claim(db: PrismaTx, ctx: Ctx, id: string, now: Date, silentSince: Date): Promise<WorkspaceExportRow | null> {
        const taken = await db.workspaceExport.updateMany({
            where: { tenantId: ctx.tenantId, id, OR: [{ status: 'QUEUED' }, { status: 'RUNNING', progressedAt: { lt: silentSince } }] },
            data: { status: 'RUNNING', progressedAt: now, runNumber: { increment: 1 }, runsWithoutPart: { increment: 1 } },
        });
        return taken.count === 1 ? this.read(db, ctx, id) : null;
    },

    /** One write of the run that holds the export: false once another run took it over or it was ended. */
    async progress(db: PrismaTx, ctx: Ctx, run: { id: string; runNumber: number }, data: Prisma.WorkspaceExportUpdateManyMutationInput): Promise<boolean> {
        const written = await db.workspaceExport.updateMany({ where: { tenantId: ctx.tenantId, id: run.id, runNumber: run.runNumber, status: 'RUNNING' }, data });
        return written.count === 1;
    },

    /** Name the part a run is about to write. */
    namePart(db: PrismaTx, ctx: Ctx, run: { id: string; runNumber: number }, parts: StoredPart[], now: Date): Promise<boolean> {
        return this.progress(db, ctx, run, { partsJson: parts, progressedAt: now });
    },

    /** Record a stored part, and where the next one begins. */
    storePart(db: PrismaTx, ctx: Ctx, run: { id: string; runNumber: number }, at: ExportProgress, now: Date): Promise<boolean> {
        return this.progress(db, ctx, run, { partsJson: at.parts, rowCountsJson: at.rowCounts, nextKind: at.nextKind, nextCursor: at.nextCursor, progressedAt: now, runsWithoutPart: 0 });
    },

    /** End an export that is under way, without files: whoever holds it writes nothing more. */
    async fail(db: PrismaTx, ctx: Ctx, id: string, failureCode: WorkspaceExportFailure, now: Date): Promise<boolean> {
        const ended = await db.workspaceExport.updateMany({ where: { tenantId: ctx.tenantId, id, finishedAt: null }, data: { status: 'FAILED', failureCode, finishedAt: now, progressedAt: now } });
        return ended.count === 1;
    },

    /** Those nobody works on: they wait since `before`, or their run gave no sign of life since then. */
    async forgotten(db: PrismaTx, ctx: Ctx, waitsSince: Date, silentSince: Date): Promise<{ id: string }[]> {
        return db.workspaceExport.findMany({
            where: { tenantId: ctx.tenantId, OR: [{ status: 'QUEUED', progressedAt: { lt: waitsSince } }, { status: 'RUNNING', progressedAt: { lt: silentSince } }] },
            select: { id: true },
            take: 5,
        });
    },

    /** Those asked for before `before` and still not finished. */
    async overdue(db: PrismaTx, ctx: Ctx, before: Date): Promise<{ id: string }[]> {
        return db.workspaceExport.findMany({ where: { tenantId: ctx.tenantId, finishedAt: null, requestedAt: { lt: before } }, select: { id: true }, take: 5 });
    },

    /** Those whose files are to go: ready ones finished before `before`, and every failed one. */
    async toRemove(db: PrismaTx, ctx: Ctx, before: Date, take: number): Promise<WorkspaceExportRow[]> {
        const rows = await db.workspaceExport.findMany({
            where: { tenantId: ctx.tenantId, removedAt: null, OR: [{ status: 'READY', finishedAt: { lt: before } }, { status: 'FAILED' }] },
            select,
            orderBy: { requestedAt: 'asc' },
            take,
        });
        return rows.map(rowOf);
    },

    /** The files are gone: a ready export is expired, a failed one stays failed. */
    async removed(db: PrismaTx, ctx: Ctx, row: Pick<WorkspaceExportRow, 'id' | 'status'>, now: Date): Promise<boolean> {
        const done = await db.workspaceExport.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, status: row.status, removedAt: null },
            data: { removedAt: now, partsJson: [], ...(row.status === 'READY' ? { status: 'EXPIRED' as const } : {}) },
        });
        return done.count === 1;
    },
};
