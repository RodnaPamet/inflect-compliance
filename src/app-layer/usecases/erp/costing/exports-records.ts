/**
 * The record of a stock export (Inflect Business P26.3): what it is pinned
 * to, how far its build is, and how it reads.
 *
 * @module usecases/erp/costing/exports-records
 */
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { findObjectByKey } from '@/lib/storage';
import { dateAsDay } from '@/lib/erp/books';
import { STOCK_EXPORT_KINDS, type StockExportKind } from '@/lib/erp/costing/export/contract';
import type { StoredTally } from '@/lib/erp/costing/export/controls';
import { stockExportChangesSchema, stockManifestSchema, type StockManifest } from '@/lib/erp/costing/export/manifest';
import { holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import type { ExportCursor, ExportScope } from './exports-rows';
import { storedAs } from './stored-reads';

/** What was read once, when the export was opened, and is never read again for it. */
export interface ExportPins {
    exportCode: string;
    company: string;
    timeZone: string;
    warehouses: { id: string; code: string; label: string }[];
    costPolicy: StockManifest['cost_policy'];
    costPolicies: StockManifest['cost_policies'];
    outside: StockManifest['outside_the_files'];
}
export interface ExportProgress {
    pins: ExportPins;
    /** The file being read, by its place in the format's order; five when all are. */
    file: number;
    cursor: ExportCursor;
    parts: Record<StockExportKind, number>;
    tallies: Record<string, StoredTally>;
}

export const exportSelect = {
    id: true, bookId: true, exportNumber: true, seriesId: true, revision: true, startsOn: true, endsOn: true, warehouseIds: true, auditRef: true, clientRef: true, requestRef: true,
    throughEntryNo: true, ledgerThroughNo: true, progressJson: true, manifestText: true, manifestSha256: true, changesJson: true, exportStatus: true, preparedByUserId: true,
    approvedByUserId: true, approvedAt: true, approvedAlone: true, closedByUserId: true, closedAt: true, closedCode: true, commandHash: true, version: true, createdAt: true,
    files: { select: { fileKind: true, exportFileName: true, rowCount: true, controlsJson: true, contentSha256: true, byteLength: true, fileStorageKey: true } },
} as const satisfies Prisma.ErpStockExportSelect;
export type ExportRow = Prisma.ErpStockExportGetPayload<{ select: typeof exportSelect }>;

const whole = z.number().int().nonnegative();
const progressSchema = z.strictObject({
    pins: z.strictObject({
        exportCode: z.string(), company: z.string(), timeZone: z.string(), warehouses: z.array(z.strictObject({ id: z.string(), code: z.string(), label: z.string() })),
        costPolicy: stockManifestSchema.shape.cost_policy, costPolicies: z.array(stockManifestSchema.shape.cost_policies.element), outside: stockManifestSchema.shape.outside_the_files,
    }),
    file: whole,
    cursor: z.strictObject({ entryNo: whole, warehouse: whole, sku: z.string() }),
    parts: z.record(z.enum(STOCK_EXPORT_KINDS), whole),
    tallies: z.record(z.string(), z.strictObject({
        rows: whole, decimals: whole, sums: z.record(z.string(), z.string()), byKind: z.record(z.string(), z.tuple([z.number(), z.string(), z.string()])),
    })),
});

export const progressOf = (row: Pick<ExportRow, 'progressJson'>): ExportProgress => storedAs(progressSchema, row.progressJson);
export const buildDone = (progress: ExportProgress): boolean => progress.file >= STOCK_EXPORT_KINDS.length;

export function scopeOf(ctx: RequestContext, row: Pick<ExportRow, 'bookId' | 'startsOn' | 'endsOn' | 'throughEntryNo'>, pins: ExportPins): ExportScope {
    return {
        tenantId: ctx.tenantId, bookId: row.bookId, startsOn: dateAsDay(row.startsOn), endsOn: dateAsDay(row.endsOn), throughEntryNo: row.throughEntryNo,
        timeZone: pins.timeZone, warehouses: pins.warehouses,
    };
}

/** A stored file's bytes, from whichever store holds it: the store may have changed since it was written. */
export async function* storedBytes(ctx: Pick<RequestContext, 'tenantId'>, key: string): AsyncGenerator<Uint8Array> {
    const object = await findObjectByKey(key, { tenantId: ctx.tenantId });
    if (!object) throw exportUnreadable();
    yield* object.open();
}

export async function readExportRow(db: PrismaTx, ctx: RequestContext, exportId: string): Promise<ExportRow> {
    if (!isErpRecordId(exportId)) throw notFound('Stock export not found.');
    const row = await db.erpStockExport.findFirst({ where: { id: exportId, tenantId: ctx.tenantId }, select: exportSelect });
    if (!row) throw notFound('Stock export not found.');
    return row;
}

/** The export, held for the rest of the transaction: two builders take turns, and none does another's part again. */
export async function lockExportRow(db: PrismaTx, ctx: RequestContext, exportId: string): Promise<ExportRow> {
    if (!isErpRecordId(exportId)) throw notFound('Stock export not found.');
    await db.$queryRawUnsafe('SELECT "id" FROM "ErpStockExport" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, exportId);
    return readExportRow(db, ctx, exportId);
}

/** Whether the caller may open files nobody has approved: a person who keeps or approves these books. */
export const worksOnExports = (ctx: RequestContext): boolean => isErpPerson(ctx) && (holdsErpKey(ctx, 'accounting_manage') || holdsErpKey(ctx, 'accounting_approve'));

export function exportView(row: ExportRow, ctx: RequestContext) {
    const { pins, file, tallies, parts } = progressOf(row);
    const { progressJson: _progress, manifestText: _text, changesJson, commandHash: _hash, files, ...rest } = row;
    const person = isErpPerson(ctx);
    const manages = person && holdsErpKey(ctx, 'accounting_manage');
    const approves = person && holdsErpKey(ctx, 'accounting_approve');
    const byKind = new Map(files.map((f) => [f.fileKind, f]));
    return {
        ...rest,
        startsOn: dateAsDay(row.startsOn), endsOn: dateAsDay(row.endsOn),
        exportCode: pins.exportCode, warehouses: pins.warehouses,
        build: {
            filesRead: Math.min(file, STOCK_EXPORT_KINDS.length), parts: STOCK_EXPORT_KINDS.reduce((sum, kind) => sum + parts[kind], 0),
            rows: STOCK_EXPORT_KINDS.reduce((sum, kind) => sum + (tallies[kind]?.rows ?? 0), 0),
        },
        changes: storedAs(stockExportChangesSchema.nullable(), changesJson),
        files: STOCK_EXPORT_KINDS.flatMap((kind) => {
            const f = byKind.get(kind);
            return f ? [{ kind, name: f.exportFileName, rows: f.rowCount, controls: f.controlsJson as Record<string, number | string>, sha256: f.contentSha256, byteLength: f.byteLength }] : [];
        }),
        can: {
            build: manages && row.exportStatus === 'BUILDING',
            approve: approves && row.exportStatus === 'PREPARED',
            reject: manages && (row.exportStatus === 'BUILDING' || row.exportStatus === 'PREPARED'),
            withdraw: approves && row.exportStatus === 'APPROVED',
            revise: manages && row.exportStatus !== 'BUILDING' && row.exportStatus !== 'PREPARED',
            download: row.exportStatus === 'APPROVED' || (row.exportStatus === 'PREPARED' && worksOnExports(ctx)),
        },
    };
}
export type ErpStockExportView = ReturnType<typeof exportView>;

export const exportAltered = (code: string, kind?: string): ConflictError =>
    new ConflictError('The stored files are not the ones that were recorded. Nothing is released from them.', { reason: 'ERP_EXPORT_ALTERED', code, ...(kind ? { kind } : {}) });
export const exportClosed = (row: Pick<ExportRow, 'exportStatus'>): ConflictError =>
    new ConflictError('This export was closed.', { reason: 'ERP_EXPORT_CLOSED', exportStatus: row.exportStatus });
export const exportUnreadable = (kind?: string): ConflictError =>
    new ConflictError('A stored file cannot be read now. Try again later.', { reason: 'ERP_EXPORT_FILE_UNREADABLE', ...(kind ? { kind } : {}) });
