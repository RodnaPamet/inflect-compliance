/**
 * The versioned Audit evidence export of a company's stock (Inflect Business
 * P26.3): opening one, releasing it, withdrawing it, and reading its files.
 *
 * An export is pinned when it is opened to the last value entry and the last
 * posted journal, so nothing booked later alters it. What did change goes in
 * the next revision of its series, which says so. Releasing takes a second
 * person, unless the workspace's owner lets one do both, and names the exact
 * manifest. ERP stops there: it calls no Audit code and writes none of its
 * records, and an auditor's counts and conclusions are never in the files.
 *
 * @module usecases/erp/costing/exports
 */
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { STOCK_EXPORT_KINDS, isStockExportKind, type StockExportKind } from '@/lib/erp/costing/export/contract';
import type { StockManifest } from '@/lib/erp/costing/export/manifest';
import { verifyStockExport } from '@/lib/erp/costing/export/verify';
import { minorAsText } from '@/lib/erp/ledger';
import { approvedAloneInTx } from '../close/approver';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf } from '../tax-support';
import { exportAltered, exportSelect, exportUnreadable, exportView, progressOf, readExportRow, storedBytes, worksOnExports, type ExportPins, type ExportProgress, type ExportRow } from './exports-records';
import { EXPORT_START } from './exports-rows';
import {
    assertStockExportActive, audit, cleanCostingDay, COSTING_CLOSED_CODES, dayInZone, lockCostingBook, readCostingBook, refuseOwnApproval, runCostingTx, type CostingClosedCode,
} from './support';

export { buildErpStockExport } from './exports-build';

/** Warehouses of one export. */
export const EXPORT_WAREHOUSES_MAX = 200;
const POLICIES_MAX = 500;

export interface ErpStockExportInput {
    commandId: string;
    startsOn: string;
    endsOn: string;
    /** Every warehouse in the company's books when absent. */
    warehouseIds?: readonly string[];
    /** How the auditor names the engagement, the client and the request. */
    auditRef: string;
    clientRef: string;
    requestRef: string;
    /** An earlier export of the same period and warehouses, whose next revision this is. */
    revisionOf?: string;
}

// ─── Opening one ──────────────────────────────────────────────────────────

/** Pin an export to the books as they stand. Its files are read afterwards. */
export async function prepareErpStockExport(ctx: RequestContext, bookId: string, input: ErpStockExportInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStockExport', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const startsOn = cleanCostingDay(input.startsOn, 'startsOn');
    const endsOn = cleanCostingDay(input.endsOn, 'endsOn');
    if (endsOn < startsOn) throw badRequest('A period ends on or after the day it starts.', { reason: 'ERP_FIELD_INVALID', field: 'endsOn' });
    const refs = { auditRef: cleanTaxRef(input.auditRef, 'auditRef'), clientRef: cleanTaxRef(input.clientRef, 'clientRef'), requestRef: cleanTaxRef(input.requestRef, 'requestRef') };
    const asked = input.warehouseIds === undefined ? null : [...new Set(input.warehouseIds)].sort();
    if (asked && (asked.length === 0 || asked.length > EXPORT_WAREHOUSES_MAX)) {
        throw badRequest(`Name 1 to ${EXPORT_WAREHOUSES_MAX} warehouses, or none for all of them.`, { reason: 'ERP_FIELD_INVALID', field: 'warehouseIds' });
    }
    const commandHash = erpFingerprint({ bookId, startsOn, endsOn, asked, ...refs, revisionOf: input.revisionOf ?? null, by: ctx.userId });
    return runCostingTx(ctx, async (db) => {
        const before = await db.erpStockExport.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: exportSelect });
        if (before) return replayOf(before, commandHash, ctx);
        const book = await lockCostingBook(db, ctx, bookId);
        const raced = await db.erpStockExport.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: exportSelect });
        if (raced) return replayOf(raced, commandHash, ctx);
        assertStockExportActive();
        if (endsOn > dayInZone(new Date(), book.timeZone)) throw badRequest('This period has not ended.', { reason: 'ERP_EXPORT_PERIOD_AHEAD', field: 'endsOn' });

        const warehouses = await exportWarehouses(db, ctx, book.id, asked);
        const warehouseIds = warehouses.map((w) => w.id).sort();
        const state = await db.erpCostingState.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id }, select: { throughMovementNumber: true, lastEntryNo: true } });
        const throughEntryNo = state?.lastEntryNo ?? 0;
        if (!state || throughEntryNo === 0) throw nothingToExport();
        await assertPeriodSettled(db, ctx, { bookId: book.id, warehouseIds, startsOn, endsOn, throughEntryNo, throughMovementNumber: state.throughMovementNumber });

        const series = input.revisionOf === undefined ? null : await seriesToRevise(db, ctx, book.id, input.revisionOf, { startsOn, endsOn, warehouseIds });
        const [numbered, posted] = [
            await db.erpStockExport.aggregate({ where: { tenantId: ctx.tenantId, bookId: book.id }, _max: { exportNumber: true } }),
            await db.erpJournal.aggregate({ where: { tenantId: ctx.tenantId, bookId: book.id }, _max: { number: true } }),
        ];
        const exportNumber = (numbered._max.exportNumber ?? 0) + 1;
        const policies = await policiesInForce(db, ctx, book.id, startsOn, endsOn);
        const pins: ExportPins = {
            exportCode: `${book.code}-EXP-${String(exportNumber).padStart(4, '0')}`, company: book.entityLabel, timeZone: book.timeZone, warehouses, ...policies,
            outside: await outsideTheFiles(db, ctx, { bookId: book.id, warehouseIds, startsOn, endsOn, throughEntryNo }),
        };
        const progress: ExportProgress = {
            pins, file: 0, cursor: EXPORT_START, parts: { stock: 0, movements: 0, sales: 0, 'purchase-costs': 0, prices: 0 }, tallies: {},
        };
        const id = randomUUID();
        const row = await db.erpStockExport.create({
            data: {
                id, tenantId: ctx.tenantId, bookId: book.id, exportNumber, seriesId: series?.seriesId ?? id, revision: series?.revision ?? 1, startsOn: dayAsDate(startsOn), endsOn: dayAsDate(endsOn),
                warehouseIds, ...refs, throughEntryNo, ledgerThroughNo: posted._max.number ?? 0, progressJson: asJson(progress), preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: exportSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_EXPORT_OPENED', entityType: 'ErpStockExport', entityId: row.id,
            detailsJson: audit('erp_stock_export_opened', {
                bookId: book.id, exportNumber, seriesId: row.seriesId, revision: row.revision, startsOn, endsOn, warehouseIds, throughEntryNo, ledgerThroughNo: row.ledgerThroughNo,
            }),
        });
        return { ...exportView(row, ctx), replayed: false };
    });
}

function replayOf(row: ExportRow, commandHash: string, ctx: RequestContext) {
    if (row.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
    return { ...exportView(row, ctx), replayed: true };
}

const nothingToExport = () => new ConflictError('There is no stock of this period to export.', { reason: 'ERP_EXPORT_EMPTY' });

async function exportWarehouses(db: PrismaTx, ctx: RequestContext, bookId: string, asked: readonly string[] | null): Promise<ExportPins['warehouses']> {
    const rows = await db.$queryRawUnsafe<{ id: string; code: string; label: string }[]>(
        `SELECT b."warehouseId" AS "id", b."warehouseCode" AS "code", w."warehouseLabel" AS "label" FROM "ErpWarehouseBook" b
           JOIN "ErpWarehouse" w ON w."tenantId" = b."tenantId" AND w."id" = b."warehouseId"
          WHERE b."tenantId" = $1 AND b."bookId" = $2 AND ($3::text[] IS NULL OR b."warehouseId" = ANY($3::text[])) ORDER BY b."warehouseCode" LIMIT $4`,
        ctx.tenantId, bookId, asked, EXPORT_WAREHOUSES_MAX + 1,
    );
    if (asked && rows.length !== asked.length) throw badRequest('A warehouse named here is not in this company\'s books.', { reason: 'ERP_EXPORT_WAREHOUSE', field: 'warehouseIds' });
    if (rows.length > EXPORT_WAREHOUSES_MAX) throw badRequest(`One export covers up to ${EXPORT_WAREHOUSES_MAX} warehouses. Name the ones to export.`, { reason: 'ERP_EXPORT_WAREHOUSES', field: 'warehouseIds' });
    if (rows.length === 0) throw nothingToExport();
    return rows;
}

interface PinnedScope { bookId: string; warehouseIds: string[]; startsOn: string; endsOn: string; throughEntryNo: number }

/** Refuse a period that is not wholly valued and posted: its files would leave something out and look whole. */
async function assertPeriodSettled(db: PrismaTx, ctx: RequestContext, s: PinnedScope & { throughMovementNumber: number }): Promise<void> {
    const [open] = await db.$queryRawUnsafe<{ ahead: number; held: number; unposted: number; foreign: number; any: boolean }[]>(
        `SELECT (SELECT COUNT(*) FROM "ErpStockMovement" m JOIN "ErpWarehouseBook" b ON b."tenantId" = m."tenantId" AND b."warehouseId" = m."warehouseId" AND m."movementNumber" > b."startAfterNumber"
                  WHERE m."tenantId" = $1 AND m."movementNumber" > $6 AND m."warehouseId" = ANY($3::text[])
                    AND EXISTS (SELECT 1 FROM "ErpStockMovementLine" l JOIN "ErpCostEvent" c ON c."tenantId" = l."tenantId" AND c."movementLineId" = l."id"
                                 WHERE l."tenantId" = m."tenantId" AND l."movementId" = m."id"))::int AS "ahead",
                (SELECT COUNT(*) FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."warehouseId" = ANY($3::text[]) AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= $5::date)::int AS "held",
                (SELECT COUNT(*) FROM "ErpValueEntry" e LEFT JOIN "ErpValueBatch" v ON v."tenantId" = e."tenantId" AND v."id" = e."batchId"
                  WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."warehouseId" = ANY($3::text[]) AND e."entryNo" <= $7 AND e."entryDay" <= $5::date AND v."batchStatus" IS DISTINCT FROM 'POSTED')::int AS "unposted",
                (SELECT COUNT(*) FROM "ErpValueEntry" e JOIN "ErpSalesOrderLine" sl ON sl."tenantId" = e."tenantId" AND sl."id" = e."salesOrderLineId" JOIN "ErpSalesOrder" so ON so."tenantId" = sl."tenantId" AND so."id" = sl."orderId"
                  WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."warehouseId" = ANY($3::text[]) AND e."entryNo" <= $7 AND e."entryDay" BETWEEN $4::date AND $5::date AND so."currency" <> 'EUR')::int AS "foreign",
                EXISTS (SELECT 1 FROM "ErpValueEntry" e WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."warehouseId" = ANY($3::text[]) AND e."entryNo" <= $7 AND e."entryDay" <= $5::date) AS "any"`,
        ctx.tenantId, s.bookId, s.warehouseIds, s.startsOn, s.endsOn, s.throughMovementNumber, s.throughEntryNo,
    );
    if (open.ahead > 0) throw new ConflictError('Stock movements wait to be valued. Value the stock first.', { reason: 'ERP_EXPORT_NOT_VALUED', movements: open.ahead });
    if (open.held > 0) throw new ConflictError('Stock of this period waits for a cost. State it first.', { reason: 'ERP_EXPORT_HELD', holds: open.held });
    if (!open.any) throw nothingToExport();
    if (open.unposted > 0) throw new ConflictError('Stock value of this period is not posted to the ledger yet. Post it first.', { reason: 'ERP_EXPORT_NOT_POSTED', entries: open.unposted });
    if (open.foreign > 0) throw new ConflictError('Goods were sold in another currency, and this format states euro only.', { reason: 'ERP_EXPORT_OTHER_CURRENCY', entries: open.foreign });
}

/** The next revision of a series. The same period and warehouses, or the two could not be compared. */
async function seriesToRevise(
    db: PrismaTx, ctx: RequestContext, bookId: string, exportId: string, asked: { startsOn: string; endsOn: string; warehouseIds: readonly string[] },
): Promise<{ seriesId: string; revision: number }> {
    const named = await readExportRow(db, ctx, exportId);
    if (named.bookId !== bookId) throw notFound('Stock export not found.');
    const last = await db.erpStockExport.findFirst({
        where: { tenantId: ctx.tenantId, seriesId: named.seriesId }, orderBy: { revision: 'desc' }, select: { id: true, revision: true, exportStatus: true, startsOn: true, endsOn: true, warehouseIds: true },
    });
    if (!last) throw notFound('Stock export not found.');
    if (last.exportStatus === 'BUILDING' || last.exportStatus === 'PREPARED') {
        throw new ConflictError('A revision of this export is under way. Finish or reject it first.', { reason: 'ERP_EXPORT_OPEN', exportId: last.id, revision: last.revision });
    }
    if (dateAsDay(last.startsOn) !== asked.startsOn || dateAsDay(last.endsOn) !== asked.endsOn || last.warehouseIds.join() !== asked.warehouseIds.join()) {
        throw new ConflictError('A revision covers the same period and warehouses. Open a new export for others.', { reason: 'ERP_EXPORT_SERIES' });
    }
    return { seriesId: named.seriesId, revision: last.revision + 1 };
}

/** Every policy that valued stock on some day of the period. */
async function policiesInForce(db: PrismaTx, ctx: RequestContext, bookId: string, startsOn: string, endsOn: string): Promise<Pick<ExportPins, 'costPolicy' | 'costPolicies'>> {
    const rows = await db.$queryRawUnsafe<{ costClass: string; revision: number; effectiveFrom: string; costMethod: string }[]>(
        `SELECT COALESCE(c."code", '') AS "costClass", p."revision", to_char(p."effectiveFrom", 'YYYY-MM-DD') AS "effectiveFrom", p."costMethod" FROM "ErpCostPolicy" p
           LEFT JOIN "ErpCostClass" c ON c."tenantId" = p."tenantId" AND c."id" = p."costClassId"
          WHERE p."tenantId" = $1 AND p."bookId" = $2 AND p."policyStatus" = 'APPROVED' AND p."effectiveFrom" <= $4::date
            AND NOT EXISTS (SELECT 1 FROM "ErpCostPolicy" n WHERE n."tenantId" = p."tenantId" AND n."bookId" = p."bookId" AND n."costClassId" IS NOT DISTINCT FROM p."costClassId"
                              AND n."policyStatus" = 'APPROVED' AND n."effectiveFrom" > p."effectiveFrom" AND n."effectiveFrom" <= $3::date)
          ORDER BY 1, 3, 2 LIMIT ${POLICIES_MAX}`,
        ctx.tenantId, bookId, startsOn, endsOn,
    );
    const costPolicies = rows.map((r) => ({
        cost_class: r.costClass, revision: r.revision, effective_from: r.effectiveFrom, method: r.costMethod === 'FIFO' ? 'fifo' as const : 'weighted_average' as const,
    }));
    if (costPolicies.length === 0) throw nothingToExport();
    const methods = new Set(costPolicies.map((p) => p.method));
    return { costPolicy: methods.size === 1 ? costPolicies[0].method : 'mixed', costPolicies };
}

/** What happened in the period and is not in its files, and what stood between two warehouses at its end. */
async function outsideTheFiles(db: PrismaTx, ctx: RequestContext, s: PinnedScope): Promise<StockManifest['outside_the_files']> {
    const [r] = await db.$queryRawUnsafe<{ lateEntries: number; lateMinor: string; heldAfter: number; transitLines: number; transitMinor: string }[]>(
        `WITH later AS (
           SELECT COUNT(*)::int AS n, COALESCE(SUM(e."valueDeltaMinor"), 0)::text AS v FROM "ErpValueEntry" e
            WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."warehouseId" = ANY($3::text[]) AND e."entryNo" <= $6 AND e."occurredDay" BETWEEN $4::date AND $5::date AND e."entryDay" > $5::date
         ), moving AS (
           SELECT SUM(l."amountMinor") AS v FROM "ErpValueEntry" e JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'TRANSIT'
            WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryNo" <= $6 AND e."entryDay" <= $5::date AND e."transferLineId" IN (
                  SELECT o."transferLineId" FROM "ErpValueEntry" o WHERE o."tenantId" = $1 AND o."bookId" = $2 AND o."warehouseId" = ANY($3::text[]) AND o."effect" = 'TRANSFER_OUT')
            GROUP BY e."transferLineId" HAVING SUM(l."amountMinor") <> 0
         )
         SELECT later.n AS "lateEntries", later.v AS "lateMinor", (SELECT COUNT(*) FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."warehouseId" = ANY($3::text[]) AND h."clearedByEntryId" IS NULL)::int AS "heldAfter",
                (SELECT COUNT(*) FROM moving)::int AS "transitLines", (SELECT COALESCE(SUM(v), 0) FROM moving)::text AS "transitMinor" FROM later`,
        ctx.tenantId, s.bookId, s.warehouseIds, s.startsOn, s.endsOn, s.throughEntryNo,
    );
    return {
        booked_after_period: { entries: r.lateEntries, value_change: minorAsText(BigInt(r.lateMinor)) }, held_after_period: { movements: r.heldAfter },
        in_transit: { transfer_lines: r.transitLines, value: minorAsText(BigInt(r.transitMinor)) },
    };
}

// ─── Deciding ─────────────────────────────────────────────────────────────

type ExportEnd = 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

/** What the caller already did, else a refusal of a stale version or a step that is not open, else null. */
function alreadyOrRefused(row: ExportRow, ctx: RequestContext, expectedVersion: number, to: ExportEnd, by: string | null, from: readonly string[]) {
    if (row.exportStatus === to && by === ctx.userId && row.version === expectedVersion + 1) return { ...exportView(row, ctx), replayed: true };
    if (row.version !== expectedVersion) throw erpStaleVersion('stock export', exportView(row, ctx));
    if (!from.includes(row.exportStatus)) throw new ConflictError('This export is not at that step.', { reason: 'ERP_EXPORT_NOT_OPEN', exportStatus: row.exportStatus });
    return null;
}

async function decideExport<D extends Record<string, unknown> | null>(
    ctx: RequestContext, exportId: string, expectedVersion: number, to: ExportEnd, from: readonly string[], decide: (db: PrismaTx, row: ExportRow) => Promise<D>,
) {
    return runCostingTx(ctx, async (db) => {
        const { bookId } = await readExportRow(db, ctx, exportId);
        // An archived book's exports are still released, refused and withdrawn, so this asks only for its lock.
        await lockTaxBook(db, bookId);
        const row = await readExportRow(db, ctx, exportId);
        const done = alreadyOrRefused(row, ctx, expectedVersion, to, to === 'APPROVED' ? row.approvedByUserId : row.closedByUserId, from);
        if (done) return done;
        const data = await decide(db, row);
        if (data === null) return null as Extract<D, null>;
        await db.erpStockExport.update({ where: { id: row.id }, data: { ...data, exportStatus: to, version: row.version + 1 }, select: { id: true } });
        const saved = await readExportRow(db, ctx, exportId);
        await logEvent(db, ctx, {
            action: `ERP_STOCK_EXPORT_${to}`, entityType: 'ErpStockExport', entityId: row.id,
            detailsJson: audit(`erp_stock_export_${to.toLowerCase()}`, {
                bookId, exportNumber: row.exportNumber, revision: row.revision, manifestSha256: row.manifestSha256,
                ...(to === 'APPROVED' ? { approvedAlone: saved.approvedAlone } : { closedCode: saved.closedCode }),
            }),
        });
        return { ...exportView(saved, ctx), replayed: false };
    });
}

/**
 * Release a prepared export to whoever asked for it. The stored files are
 * counted and hashed again first, and the approval names the manifest read.
 */
export async function approveErpStockExport(ctx: RequestContext, exportId: string, input: { expectedVersion: number; manifestSha256: string }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpStockExport', exportId);
    const first = await runCostingTx(ctx, async (db) => {
        const row = await readExportRow(db, ctx, exportId);
        const done = alreadyOrRefused(row, ctx, input.expectedVersion, 'APPROVED', row.approvedByUserId, ['PREPARED']);
        if (done) return { done };
        if (row.manifestSha256 !== input.manifestSha256) throw new ConflictError('This is not the content you read.', { reason: 'ERP_CONTENT_CHANGED' });
        assertStockExportActive();
        return { row, alone: await approvedAloneInTx(db, ctx, row.bookId, row.preparedByUserId) };
    });
    if (first.done) return first.done;
    if (first.alone === null) return refuseOwnApproval(ctx, 'ErpStockExport', exportId);
    await assertStoredFilesWhole(ctx, first.row);
    const outcome = await decideExport(ctx, exportId, input.expectedVersion, 'APPROVED', ['PREPARED'], async (db, row) => {
        const approvedAlone = await approvedAloneInTx(db, ctx, row.bookId, row.preparedByUserId);
        if (approvedAlone === null) return null;
        await assertErpEffectsOpenInTx(db, ctx, { bookId: row.bookId, domain: 'STOCK', act: 'SEND' });
        return { approvedByUserId: ctx.userId, approvedAt: new Date(), approvedAlone };
    });
    return outcome ?? refuseOwnApproval(ctx, 'ErpStockExport', exportId);
}

async function assertStoredFilesWhole(ctx: RequestContext, row: ExportRow): Promise<void> {
    const checked = await (async () => {
        try {
            return await verifyStockExport(row.manifestText as string, Object.fromEntries(row.files.map((f) => [f.fileKind, storedBytes(ctx, f.fileStorageKey)])));
        } catch {
            throw exportUnreadable();
        }
    })();
    if (!checked.ok) throw exportAltered(checked.code, checked.kind);
}

/** Close an export nobody released. Its parts go; what was completed of it stays on the record. */
export async function rejectErpStockExport(ctx: RequestContext, exportId: string, input: { expectedVersion: number; closedCode: CostingClosedCode }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStockExport', exportId);
    const closedCode = oneOf(input.closedCode, COSTING_CLOSED_CODES, 'closedCode');
    return decideExport(ctx, exportId, input.expectedVersion, 'REJECTED', ['BUILDING', 'PREPARED'], async (db, row) => {
        await db.erpStockExportPart.deleteMany({ where: { tenantId: ctx.tenantId, exportId: row.id } });
        return { closedByUserId: ctx.userId, closedAt: new Date(), closedCode };
    });
}

/** Take back a released export that is disputed. Its hashes and rows stay, and nobody is given its files again. */
export async function withdrawErpStockExport(ctx: RequestContext, exportId: string, input: { expectedVersion: number; closedCode: CostingClosedCode }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpStockExport', exportId);
    const closedCode = oneOf(input.closedCode, COSTING_CLOSED_CODES, 'closedCode');
    return decideExport(ctx, exportId, input.expectedVersion, 'WITHDRAWN', ['APPROVED'], async () => ({ closedByUserId: ctx.userId, closedAt: new Date(), closedCode }));
}

// ─── Reading ──────────────────────────────────────────────────────────────

export async function getErpStockExport(ctx: RequestContext, exportId: string) {
    await assertErp(ctx, 'view', 'ErpStockExport', exportId);
    return runInTenantContext(ctx, async (db) => exportView(await readExportRow(db, ctx, exportId), ctx));
}

/** A book's exports, the latest first. */
export async function listErpStockExports(ctx: RequestContext, bookId: string, page: { beforeNumber?: number; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpStockExport', bookId);
    const take = erpPageSize(page.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readCostingBook(db, ctx, bookId);
        const rows = await db.erpStockExport.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, ...(page.beforeNumber === undefined ? {} : { exportNumber: { lt: page.beforeNumber } }) },
            orderBy: { exportNumber: 'desc' }, select: exportSelect, take: take + 1,
        });
        const shown = rows.slice(0, take).map((row) => exportView(row, ctx));
        return { items: shown, nextBefore: rows.length > take ? shown[shown.length - 1].exportNumber : null };
    });
}

/**
 * One file, or the manifest, of a released export. The bytes are hashed before
 * any is given out, and again as they go, so an altered file never arrives
 * whole. Files nobody has released yet go only to the people of these books,
 * under a name that says so.
 */
export async function readErpStockExportFile(ctx: RequestContext, exportId: string, kind: StockExportKind | 'manifest') {
    await assertErp(ctx, 'view', 'ErpStockExport', exportId);
    if (kind !== 'manifest' && !isStockExportKind(kind)) throw notFound('This export has no such file.');
    const row = await runInTenantContext(ctx, (db) => readExportRow(db, ctx, exportId));
    const released = row.exportStatus === 'APPROVED';
    if (!released && !(row.exportStatus === 'PREPARED' && worksOnExports(ctx))) {
        throw new ConflictError('Only an approved export gives out its files.', { reason: 'ERP_EXPORT_NOT_RELEASED', exportStatus: row.exportStatus });
    }
    const text = row.manifestText as string;
    const file = kind === 'manifest'
        ? { name: 'manifest.json', mimeType: 'application/json', sha256: row.manifestSha256 as string, byteLength: Buffer.byteLength(text), open: () => Readable.from([Buffer.from(text)]) }
        : storedFile(ctx, row, kind);
    if (await digestOf(file.open(), kind) !== file.sha256) {
        await logDownload(ctx, row, kind, file.sha256, 'ERP_STOCK_EXPORT_FILE_ALTERED');
        throw exportAltered('FILE_HASH', kind);
    }
    await logDownload(ctx, row, kind, file.sha256, 'ERP_STOCK_EXPORT_DOWNLOADED');
    return {
        fileName: `${released ? '' : 'NOT-APPROVED-'}${stockEvidenceFileName(row, file.name)}`, mimeType: file.mimeType, sha256: file.sha256, byteLength: file.byteLength, released,
        stream: Readable.from(guarded(file.open(), file.sha256, kind)),
    };
}

function storedFile(ctx: RequestContext, row: ExportRow, kind: StockExportKind) {
    const f = row.files.find((one) => one.fileKind === kind);
    if (!f || row.files.length !== STOCK_EXPORT_KINDS.length) throw exportAltered('FILE_MISSING', kind);
    return { name: f.exportFileName, mimeType: 'text/csv; charset=utf-8', sha256: f.contentSha256, byteLength: f.byteLength, open: () => storedBytes(ctx, f.fileStorageKey) };
}

/** What a file is called once it has left ERP. */
export const stockEvidenceFileName = (row: Pick<ExportRow, 'progressJson'>, name: string): string => `${progressOf(row).pins.exportCode}-${name}`;

/**
 * A released file by its own id, for the export of ERP's records (#6956), whose door has asked who
 * takes it and records that. `null`: no such file, or its export is not released, or no longer.
 */
export async function findStockEvidenceFile(db: PrismaTx, tenantId: string, fileId: string) {
    const file = await db.erpStockExportFile.findFirst({
        where: { id: fileId, tenantId, export: { exportStatus: 'APPROVED' } },
        select: { fileKind: true, exportFileName: true, contentSha256: true, byteLength: true, fileStorageKey: true, export: { select: { progressJson: true } } },
    });
    if (!file) return null;
    const open = () => storedBytes({ tenantId }, file.fileStorageKey);
    return {
        read: async () => {
            if (await digestOf(open(), file.fileKind) !== file.contentSha256) throw exportAltered('FILE_HASH', file.fileKind);
            return { body: Readable.from(guarded(open(), file.contentSha256, file.fileKind)), byteCount: file.byteLength, fileName: stockEvidenceFileName(file.export, file.exportFileName) };
        },
    };
}

async function digestOf(bytes: AsyncIterable<Uint8Array>, kind: string): Promise<string> {
    const hash = createHash('sha256');
    try {
        for await (const chunk of bytes) hash.update(chunk);
    } catch {
        throw exportUnreadable(kind);
    }
    return hash.digest('hex');
}

/** The bytes again, cut short of their end when they are no longer the ones just checked. */
async function* guarded(bytes: AsyncIterable<Uint8Array>, sha256: string, kind: string): AsyncGenerator<Uint8Array> {
    const hash = createHash('sha256');
    let held: Uint8Array | null = null;
    for await (const chunk of bytes) {
        if (held) yield held;
        hash.update(chunk);
        held = chunk;
    }
    if (hash.digest('hex') !== sha256) throw exportAltered('FILE_HASH', kind);
    if (held) yield held;
}

async function logDownload(ctx: RequestContext, row: ExportRow, kind: string, contentSha256: string, action: string): Promise<void> {
    await runInTenantContext(ctx, (db) => logEvent(db, ctx, {
        action, entityType: 'ErpStockExport', entityId: row.id,
        detailsJson: audit(action.toLowerCase(), { bookId: row.bookId, exportNumber: row.exportNumber, revision: row.revision, exportStatus: row.exportStatus, fileKind: kind, contentSha256 }),
    }));
}
