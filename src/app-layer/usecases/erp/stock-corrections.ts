/**
 * Stock corrected, and a movement undone (Inflect Business P25.2a).
 *
 * A correction is stock that no order or transfer explains: a count that
 * differs, damage, a mistake. One person prepares it with a closed reason,
 * another approves it, and only then does anything move. It is the only
 * movement a FROZEN warehouse takes.
 *
 * A movement is never edited. Undoing one is a correction whose lines are
 * the exact inverse of its lines, each naming the line it undoes: once, and
 * only while the stock it put down is still there. What a reservation gave
 * to a dispatch comes back as free stock.
 *
 * @module usecases/erp/stock-corrections
 */
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, isCalendarDay } from '@/lib/erp/books';
import { formatQuantity, QUANTITY_SCALE, quantityOf } from '@/lib/erp/quantity';
import {
    ERP_STOCK_REVERSIBLE_KINDS,
    ERP_STOCK_REVERSIBLE_SOURCES,
    inverseOf,
    outgoingFirst,
    stockCodeOf,
    type StockCorrectionReason,
} from '@/lib/erp/stock';
import { lockPurchaseOrderInTx } from './purchase-orders';
import { readOpenStockWindowInTx, type StockDecisionListQuery } from './stock-activations';
import {
    assertMayDecideStock,
    assertStockDecider,
    plannedLinesOf,
    plannedStockLinesInTx,
    stockDecisionCan,
    stockDecisionReplayed,
    type StockDecisionInput,
    type StockPlannedLine,
} from './stock-decisions';
import {
    assertStockCommandId,
    assertStockWritesActive,
    lockStockInTx,
    postStockMovementInTx,
    readStockMovementInTx,
    runStockTx,
    type StockLineInput,
    type StockMovementRow,
} from './stock-journal';
import { askedLines, enteredQuantity, invalidStockField, readStockBinsInTx, readStockItemsInTx, stockPairKey } from './stock-lines';
import { cleanOccurredAt, cleanStockReference } from './stock-movements';
import { assertErpInventory, assertErpInventoryPerson, erpFingerprint, erpPageSize, isErpRecordId } from './policy';

const CORRECTION_SELECT = {
    id: true, correctionNumber: true, warehouseId: true, reasonCode: true, occurredAt: true, linesJson: true, contentHash: true,
    reversesMovementId: true, supportRef: true, status: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true,
    decidedAt: true, movementId: true, commandHash: true, version: true,
} satisfies Prisma.ErpStockCorrectionSelect;
type CorrectionRow = Prisma.ErpStockCorrectionGetPayload<{ select: typeof CORRECTION_SELECT }>;

function correctionView(ctx: RequestContext, row: CorrectionRow) {
    const { linesJson, commandHash: _hash, ...rest } = row;
    const lines = plannedLinesOf(linesJson).map((l, i) => ({ lineNo: i + 1, ...l }));
    return { ...rest, lines, can: stockDecisionCan(ctx, row) };
}
export type StockCorrectionView = ReturnType<typeof correctionView>;

async function readCorrection(db: PrismaTx, ctx: RequestContext, id: string): Promise<CorrectionRow> {
    const row = isErpRecordId(id)
        ? await db.erpStockCorrection.findFirst({ where: { tenantId: ctx.tenantId, id }, select: CORRECTION_SELECT })
        : null;
    if (!row) throw notFound('Correction not found.');
    return row;
}

export interface StockCorrectionLineRequest {
    itemId: string;
    binId: string;
    /** IN puts stock on hand, OUT takes it off. */
    direction: 'IN' | 'OUT';
    /** Left out for a serial number, which is one unit. */
    quantity?: string | null;
    unitId?: string | null;
    lotCode?: string | null;
    /** Only for a lot nobody has recorded yet; a known lot keeps its own. */
    expiryDay?: string | null;
    serialCode?: string | null;
}

interface PrepareCommon {
    /** Where the count sheet or the report is kept. */
    supportRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

export interface PrepareStockCorrectionInput extends PrepareCommon {
    warehouseId: string;
    reasonCode: StockCorrectionReason;
    lines: readonly StockCorrectionLineRequest[];
}

export interface PrepareStockReversalInput extends PrepareCommon {
    /** The movement to undo, whole. */
    movementId: string;
}

/** A person's lines, checked against the items, the bins and the lots on record. */
async function plannedCorrection(db: PrismaTx, ctx: RequestContext, input: PrepareStockCorrectionInput): Promise<StockPlannedLine[]> {
    const items = await readStockItemsInTx(db, ctx, input.lines.map((l) => l.itemId));
    const bins = await readStockBinsInTx(db, ctx, input.warehouseId, input.lines.map((l) => l.binId));
    const lotCodes = input.lines.flatMap((l) => stockCodeOf(l.lotCode) ?? []);
    const lots = await db.erpStockLot.findMany({
        where: { tenantId: ctx.tenantId, itemId: { in: [...items.keys()] }, lotCode: { in: lotCodes } },
        select: { itemId: true, lotCode: true, expiryDay: true }, take: 5000,
    });
    const known = new Map(lots.map((l) => [stockPairKey(l.itemId, l.lotCode), l.expiryDay ? dateAsDay(l.expiryDay) : null]));
    const planned = input.lines.map((line) => {
        const item = items.get(line.itemId);
        if (!item) throw notFound('Item not found.');
        if (line.direction === 'IN' && !bins.get(line.binId)?.active) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
        const lotCode = stockCodeOf(line.lotCode);
        const serialCode = stockCodeOf(line.serialCode);
        if ((item.tracking === 'LOT') !== (lotCode !== null)) invalidStockField('lotCode', 'Name the lot exactly where the item is kept in lots.');
        if ((item.tracking === 'SERIAL') !== (serialCode !== null)) {
            invalidStockField('serialCode', 'Name the serial numbers exactly where the item is kept by them.');
        }
        let expiryDay = line.expiryDay ?? null;
        if (lotCode !== null) {
            const kept = known.get(stockPairKey(item.id, lotCode));
            if (kept === undefined && line.direction === 'OUT') throw notFound('Lot not found.');
            if (kept !== undefined && expiryDay !== null && expiryDay !== kept) {
                throw new ConflictError('That lot was received with another expiry day.', { reason: 'ERP_STOCK_LOT_EXPIRY_DIFFERS' });
            }
            if (kept !== undefined) expiryDay = kept;
        }
        if ((expiryDay !== null) !== (lotCode !== null && item.expiryTracked) || (expiryDay !== null && !isCalendarDay(expiryDay))) {
            invalidStockField('expiryDay', 'A lot names its expiry day exactly where the item tracks one, as YYYY-MM-DD.');
        }
        const quantity = serialCode !== null && line.quantity == null ? QUANTITY_SCALE : enteredQuantity(item, line.quantity, line.unitId).base;
        if (serialCode !== null && quantity !== QUANTITY_SCALE) invalidStockField('quantity', 'A serial number is one unit.');
        const onHandDelta = line.direction === 'IN' ? quantity : -quantity;
        return { itemId: item.id, binId: line.binId, lotCode, expiryDay, serialCode, quantity: formatQuantity(onHandDelta), onHandDelta };
    });
    return outgoingFirst(planned).map(({ onHandDelta: _delta, ...line }) => line);
}

/** A movement that may still be undone, else the refusal that says why not. */
async function reversibleMovement(db: PrismaTx, ctx: RequestContext, movementId: string): Promise<StockMovementRow> {
    const movement = isErpRecordId(movementId) ? await readStockMovementInTx(db, ctx, { id: movementId }) : null;
    if (!movement) throw notFound('Stock movement not found.');
    if (
        movement.reversesMovementId !== null ||
        !ERP_STOCK_REVERSIBLE_KINDS.includes(movement.kind) ||
        !ERP_STOCK_REVERSIBLE_SOURCES.includes(movement.sourceKind)
    ) {
        throw new ConflictError('That movement cannot be undone.', { reason: 'ERP_STOCK_NOT_REVERSIBLE' });
    }
    const undone = await db.erpStockMovement.findFirst({ where: { tenantId: ctx.tenantId, reversesMovementId: movementId }, select: { id: true } });
    if (undone) throw new ConflictError('That movement was already undone.', { reason: 'ERP_STOCK_ALREADY_REVERSED', movementId: undone.id });
    return movement;
}

async function plannedReversal(db: PrismaTx, ctx: RequestContext, movement: StockMovementRow): Promise<StockPlannedLine[]> {
    const lotIds = [...new Set(movement.lines.flatMap((l) => l.lotId ?? []))];
    const lots = await db.erpStockLot.findMany({
        where: { tenantId: ctx.tenantId, id: { in: lotIds } }, select: { id: true, expiryDay: true }, take: lotIds.length + 1,
    });
    const expiry = new Map(lots.map((l) => [l.id, l.expiryDay ? dateAsDay(l.expiryDay) : null]));
    return inverseOf(movement.lines.map((l) => ({ ...l, onHandDelta: quantityOf(l.onHandDelta) }))).map(({ line, onHandDelta, reversesLineId }) => ({
        itemId: line.itemId, binId: line.binId, lotCode: line.lotCode, expiryDay: line.lotId ? (expiry.get(line.lotId) ?? null) : null,
        serialCode: line.serialCode, quantity: formatQuantity(onHandDelta), reversesLineId,
    }));
}

interface CorrectionPlan {
    warehouseId: string;
    reasonCode: StockCorrectionReason | 'REVERSAL';
    reversesMovementId: string | null;
    lines: StockPlannedLine[];
}

type PreparedAnswer = Promise<{ correction: StockCorrectionView; replayed: boolean }>;

async function prepare(
    ctx: RequestContext, input: PrepareCommon, asked: unknown, plan: (db: PrismaTx) => Promise<CorrectionPlan>,
): PreparedAnswer {
    const commandId = assertStockCommandId(input.commandId);
    const supportRef = cleanStockReference('supportRef', input.supportRef);
    const occurredAt = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({ asked, supportRef, occurredAt: input.occurredAt ?? null });
    return runStockTx(ctx, async (db) => {
        // One at a time, so a command is answered once and the numbers have no gap.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-correction:${ctx.tenantId}`);
        const prior = await db.erpStockCorrection.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: CORRECTION_SELECT });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another correction.', { reason: 'ERP_STOCK_COMMAND_REUSED' });
            }
            return { correction: correctionView(ctx, prior), replayed: true };
        }
        const { warehouseId, reasonCode, reversesMovementId, lines } = await plan(db);
        const open = await readOpenStockWindowInTx(db, ctx, warehouseId);
        if (open?.writer !== 'ERP') {
            throw new ConflictError('Another system keeps the stock of this warehouse.', { reason: 'ERP_STOCK_WRITER_EXTERNAL' });
        }
        if (occurredAt.getTime() < open.validFrom.getTime()) {
            throw new ConflictError('That is before ERP took this warehouse over.', { reason: 'ERP_STOCK_BEFORE_CUTOVER' });
        }
        const last = await db.erpStockCorrection.findFirst({
            where: { tenantId: ctx.tenantId }, orderBy: { correctionNumber: 'desc' }, select: { correctionNumber: true },
        });
        const row = await db.erpStockCorrection.create({
            data: {
                tenantId: ctx.tenantId, correctionNumber: (last?.correctionNumber ?? 0) + 1, warehouseId, reasonCode, occurredAt, linesJson: lines,
                contentHash: erpFingerprint({ warehouseId, reasonCode, occurredAt: occurredAt.toISOString(), reversesMovementId, supportRef, lines }),
                reversesMovementId, supportRef, preparedByUserId: ctx.userId, commandId, commandHash,
            },
            select: CORRECTION_SELECT,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_CORRECTION_PREPARED', entityType: 'ErpStockCorrection', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_correction_prepared', correctionNumber: row.correctionNumber, warehouseId, reasonCode,
                reversesMovementId, lineCount: lines.length, contentHash: row.contentHash,
            },
        });
        return { correction: correctionView(ctx, row), replayed: false };
    });
}

/** Prepare a correction. Nothing moves until another person approves it. */
export async function prepareStockCorrection(ctx: RequestContext, input: PrepareStockCorrectionInput): PreparedAnswer {
    await assertErpInventoryPerson(ctx, 'manage', 'ErpStockCorrection', input.warehouseId);
    askedLines(input.lines);
    if (!isErpRecordId(input.warehouseId)) throw notFound('Warehouse not found.');
    const asked = {
        warehouseId: input.warehouseId, reasonCode: input.reasonCode,
        lines: input.lines.map((l) => ({
            itemId: l.itemId, binId: l.binId, direction: l.direction, quantity: l.quantity ?? null, unitId: l.unitId ?? null,
            lotCode: l.lotCode ?? null, expiryDay: l.expiryDay ?? null, serialCode: l.serialCode ?? null,
        })),
    };
    return prepare(ctx, input, asked, async (db) => {
        const warehouse = await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: input.warehouseId }, select: { id: true } });
        if (!warehouse) throw notFound('Warehouse not found.');
        return { warehouseId: input.warehouseId, reasonCode: input.reasonCode, reversesMovementId: null, lines: await plannedCorrection(db, ctx, input) };
    });
}

/** Prepare the undoing of one movement, whole. */
export async function prepareStockReversal(ctx: RequestContext, input: PrepareStockReversalInput): PreparedAnswer {
    await assertErpInventoryPerson(ctx, 'manage', 'ErpStockMovement', input.movementId);
    return prepare(ctx, input, { reversesMovementId: input.movementId }, async (db) => {
        const movement = await reversibleMovement(db, ctx, input.movementId);
        return { warehouseId: movement.warehouseId, reasonCode: 'REVERSAL', reversesMovementId: movement.id, lines: await plannedReversal(db, ctx, movement) };
    });
}

/** Approve, which moves the stock, or reject. */
export async function decideStockCorrection(
    ctx: RequestContext,
    correctionId: string,
    input: StockDecisionInput,
): Promise<{ correction: StockCorrectionView; replayed: boolean }> {
    await assertMayDecideStock(ctx, 'ErpStockCorrection', correctionId);
    return runStockTx(ctx, async (db) => {
        const named = await readCorrection(db, ctx, correctionId);
        await assertStockDecider(ctx, 'ErpStockCorrection', named, input.decision);
        const planned = plannedLinesOf(named.linesJson);
        await lockStockInTx(db, ctx, { warehouseIds: [named.warehouseId], itemIds: planned.map((l) => l.itemId) });
        await db.$queryRawUnsafe<{ id: string }[]>(
            'SELECT "id" FROM "ErpStockCorrection" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, named.id,
        );
        const row = await readCorrection(db, ctx, correctionId);
        if (stockDecisionReplayed(ctx, row, input)) return { correction: correctionView(ctx, row), replayed: true };
        const approve = input.decision === 'APPROVE';
        if (approve) assertStockWritesActive();
        const movementId = approve ? randomUUID() : null;
        const reversed = approve && row.reversesMovementId ? await reversibleMovement(db, ctx, row.reversesMovementId) : null;
        // Its order follows the undoing, and its row is held before the movement number is.
        if (reversed?.sourceKind === 'PURCHASE_ORDER' && reversed.sourceId) await lockPurchaseOrderInTx(db, ctx, reversed.sourceId);
        await db.erpStockCorrection.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, version: row.version },
            data: { status: approve ? 'APPROVED' : 'REJECTED', decidedByUserId: ctx.userId, decidedAt: new Date(), movementId, version: { increment: 1 } },
        });
        if (movementId) {
            await postStockMovementInTx(db, ctx, {
                id: movementId, kind: 'CORRECTION', warehouseId: row.warehouseId, occurredAt: row.occurredAt, sourceKind: 'CORRECTION', sourceId: row.id,
                orderReference: reversed?.orderReference ?? null, documentRef: row.supportRef, reversesMovementId: row.reversesMovementId,
                createdByUserId: row.preparedByUserId, approvedByUserId: ctx.userId, commandId: `#correction:${row.id}`, commandHash: row.contentHash,
                lines: withSourceLines(await plannedStockLinesInTx(db, ctx, planned), reversed),
            });
        }
        await logEvent(db, ctx, {
            action: approve ? 'ERP_STOCK_CORRECTION_APPROVED' : 'ERP_STOCK_CORRECTION_REJECTED', entityType: 'ErpStockCorrection', entityId: row.id,
            detailsJson: {
                category: 'custom', event: approve ? 'erp_stock_correction_approved' : 'erp_stock_correction_rejected',
                correctionNumber: row.correctionNumber, warehouseId: row.warehouseId, reasonCode: row.reasonCode,
                preparedByUserId: row.preparedByUserId, contentHash: row.contentHash, movementId,
            },
        });
        return { correction: correctionView(ctx, await readCorrection(db, ctx, row.id)), replayed: false };
    });
}

export interface TransferWriteOff {
    exceptionId: string;
    warehouseId: string;
    /** Who reported the units missing: the first person of the two. */
    reportedByUserId: string;
    occurredAt: Date;
    /** The units as they stand in the bin they were put down in, with a minus. */
    line: StockPlannedLine;
    sourceLineId: string;
}

/**
 * Units that were sent and never found (P25.2b). Whoever reported them
 * missing prepared this, and whoever resolves the exception approves it: two
 * people, as on every correction. It is written in two halves, because the
 * units first arrive in the journal and are then taken off it.
 */
export async function prepareTransferWriteOffInTx(
    db: PrismaTx, ctx: RequestContext, writeOff: TransferWriteOff,
): Promise<{ correctionId: string; approve: () => Promise<string> }> {
    const { exceptionId, warehouseId, occurredAt, line } = writeOff;
    const lines = [line];
    const reasonCode = 'COUNT_DIFFERENCE';
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-correction:${ctx.tenantId}`);
    const last = await db.erpStockCorrection.findFirst({
        where: { tenantId: ctx.tenantId }, orderBy: { correctionNumber: 'desc' }, select: { correctionNumber: true },
    });
    const contentHash = erpFingerprint({
        warehouseId, reasonCode, occurredAt: occurredAt.toISOString(), reversesMovementId: null, supportRef: null, lines,
    });
    const row = await db.erpStockCorrection.create({
        data: {
            tenantId: ctx.tenantId, correctionNumber: (last?.correctionNumber ?? 0) + 1, warehouseId, reasonCode, occurredAt, linesJson: lines, contentHash,
            preparedByUserId: writeOff.reportedByUserId, preparedAt: new Date(), commandId: `#exception:${exceptionId}`, commandHash: contentHash,
        },
        select: CORRECTION_SELECT,
    });
    const approve = async (): Promise<string> => {
        const movementId = randomUUID();
        await db.erpStockCorrection.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, version: row.version },
            data: { status: 'APPROVED', decidedByUserId: ctx.userId, decidedAt: new Date(), movementId, version: { increment: 1 } },
        });
        await postStockMovementInTx(db, ctx, {
            id: movementId, kind: 'CORRECTION', warehouseId, occurredAt, sourceKind: 'CORRECTION', sourceId: row.id,
            createdByUserId: row.preparedByUserId, approvedByUserId: ctx.userId, commandId: `#correction:${row.id}`, commandHash: contentHash,
            lines: (await plannedStockLinesInTx(db, ctx, lines)).map((l) => ({ ...l, sourceLineId: writeOff.sourceLineId })),
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_CORRECTION_APPROVED', entityType: 'ErpStockCorrection', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_correction_approved', correctionNumber: row.correctionNumber, warehouseId, reasonCode,
                preparedByUserId: row.preparedByUserId, contentHash, movementId, exceptionId,
            },
        });
        return movementId;
    };
    return { correctionId: row.id, approve };
}

/** A reversal's lines are about the source lines the movement was about. */
function withSourceLines(lines: StockLineInput[], reversed: StockMovementRow | null): StockLineInput[] {
    if (!reversed) return lines;
    const sources = new Map(reversed.lines.map((l) => [l.id, l.sourceLineId]));
    return lines.map((l) => ({ ...l, sourceLineId: l.reversesLineId ? (sources.get(l.reversesLineId) ?? null) : null }));
}

/** Corrections, newest first, without their lines. */
export async function listStockCorrections(ctx: RequestContext, query: StockDecisionListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockCorrection');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpStockCorrection.findMany({
            where: { tenantId: ctx.tenantId, ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}), ...(query.status ? { status: query.status } : {}) },
            orderBy: [{ correctionNumber: 'desc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: {
                id: true, correctionNumber: true, warehouseId: true, reasonCode: true, occurredAt: true, reversesMovementId: true, supportRef: true,
                status: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true, movementId: true,
            },
        });
        const items = rows.slice(0, take).map((r) => ({ ...r, can: stockDecisionCan(ctx, r) }));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

export async function getStockCorrection(ctx: RequestContext, correctionId: string): Promise<StockCorrectionView> {
    await assertErpInventory(ctx, 'view', 'ErpStockCorrection', correctionId);
    return runInTenantContext(ctx, async (db) => correctionView(ctx, await readCorrection(db, ctx, correctionId)));
}
