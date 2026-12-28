/**
 * Stock carried from one warehouse to another (Inflect Business P25.2b).
 *
 * A transfer is two halves. The dispatch takes free stock out of the source
 * (TRANSFER_OUT) and writes what was sent; from then on it is in transit, in
 * neither warehouse's balance. Each receipt puts some of it on hand at the
 * destination (TRANSFER_IN). Nothing makes the second half follow the first:
 * a receipt that never happens leaves the units in transit, where the
 * transfer, the availability read and the conservation read all show them.
 *
 * Rules a careless edit undoes:
 * - Lots and serials travel with their line. A receipt names the transfer
 *   line and a bin, never a lot of its own, so nothing changes identity on
 *   the way.
 * - Units reported missing are not receivable until their exception is
 *   resolved (`stock-exceptions.ts`): the same unit cannot arrive and be
 *   missing.
 * - Each half asks about its own warehouse. A frozen destination does not
 *   stop a dispatch; it stops the receipt. Both must be ERP's to keep when
 *   the transfer leaves, and a warehouse with stock on its way is not handed
 *   back.
 * - `received` and the status are the line trigger's
 *   (`erp_stock_transfer_move`), never written here.
 *
 * @module usecases/erp/stock-transfers
 */
import { randomUUID } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { formatQuantity } from '@/lib/erp/quantity';
import { stockDayOf } from '@/lib/erp/stock';
import { stockTransferLabel, transferLinesOf, type StockTransferStatus } from '@/lib/erp/stock-transfers';
import {
    assertStockCommandId,
    assertStockWritesActive,
    findStockReplay,
    lockStockInTx,
    postStockMovementInTx,
    runStockTx,
    stockMovementView,
    type StockLineInput,
    type StockMovementView,
} from './stock-journal';
import { allocatedLines, allocateLinesInTx, askedLines, enteredQuantity, invalidStockField, readStockBinsInTx, readStockItemsInTx, type StockAllocationRequest } from './stock-lines';
import { askedKey, cleanOccurredAt, cleanStockReference } from './stock-movements';
import { breakdownOf, lockTransferInTx, readTransferInTx, TRANSFER_SELECT, transferRowView, transferViewInTx, type StockTransferView } from './stock-transfer-records';
import { assertErpInventory, erpFingerprint, erpPageSize, isErpRecordId } from './policy';

export interface StockTransferAnswer { transfer: StockTransferView; movement: StockMovementView; replayed: boolean }

export interface DispatchErpStockTransferInput {
    fromWarehouseId: string;
    toWarehouseId: string;
    lines: readonly StockAllocationRequest[];
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

/** Send free stock to another warehouse, soonest expiry first unless a bin, a lot or serials are named. */
export async function dispatchErpStockTransfer(ctx: RequestContext, input: DispatchErpStockTransferInput): Promise<StockTransferAnswer> {
    await assertErpInventory(ctx, 'warehouse', 'ErpWarehouse', input.fromWarehouseId);
    const { fromWarehouseId, toWarehouseId } = input;
    if (!isErpRecordId(fromWarehouseId) || !isErpRecordId(toWarehouseId)) throw notFound('Warehouse not found.');
    if (fromWarehouseId === toWarehouseId) invalidStockField('toWarehouseId', 'A transfer goes to another warehouse. Between bins of one it is a relocation.');
    const commandId = assertStockCommandId(input.commandId);
    const lines = askedLines(input.lines).map((l) => ({ ...l, sourceLineId: null }));
    const documentRef = cleanStockReference('documentRef', input.documentRef);
    const occurredAt = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({
        act: 'TRANSFER_OUT', fromWarehouseId, toWarehouseId, documentRef, occurredAt: input.occurredAt ?? null, lines: lines.map(askedKey),
    });
    const itemIds = lines.map((l) => l.itemId);
    return runStockTx(ctx, async (db) => {
        await lockStockInTx(db, ctx, { warehouseIds: [fromWarehouseId, toWarehouseId], itemIds });
        const prior = await findStockReplay(db, ctx, commandId, commandHash);
        if (prior) return { transfer: await transferViewInTx(db, ctx, prior.sourceId ?? ''), movement: stockMovementView(prior), replayed: true };
        assertStockWritesActive();
        const kept = await db.erpStockAuthority.findMany({
            where: { tenantId: ctx.tenantId, warehouseId: { in: [fromWarehouseId, toWarehouseId] }, validTo: null }, select: { writer: true }, take: 2,
        });
        if (kept.length < 2) throw notFound('Warehouse not found.');
        if (kept.some((k) => k.writer !== 'ERP')) {
            throw new ConflictError('Another system keeps the stock of this warehouse.', { reason: 'ERP_STOCK_WRITER_EXTERNAL' });
        }
        const items = await readStockItemsInTx(db, ctx, itemIds);
        const parts = await allocateLinesInTx(db, ctx, { warehouseId: fromWarehouseId, day: stockDayOf(occurredAt), items, lines });
        const { lines: sent, lineOf } = transferLinesOf(parts);
        const lineIds = sent.map(() => randomUUID());
        const movementId = randomUUID();
        // One at a time, so the numbers have no gap.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-transfer:${ctx.tenantId}`);
        const last = await db.erpStockTransfer.findFirst({
            where: { tenantId: ctx.tenantId }, orderBy: { transferNumber: 'desc' }, select: { transferNumber: true },
        });
        // The codes are the triggers' to set.
        const transfer = await db.erpStockTransfer.create({
            data: {
                tenantId: ctx.tenantId, transferNumber: (last?.transferNumber ?? 0) + 1, fromWarehouseId, fromWarehouseCode: '', toWarehouseId, toWarehouseCode: '',
                dispatchMovementId: movementId, documentRef, dispatchedAt: occurredAt, lineCount: sent.length, createdByUserId: ctx.userId,
            },
            select: TRANSFER_SELECT,
        });
        await db.erpStockTransferLine.createMany({
            data: sent.map((l, i) => ({
                id: lineIds[i], tenantId: ctx.tenantId, transferId: transfer.id, lineNo: i + 1, itemId: l.itemId, itemSku: '', lotId: l.lotId, serialId: l.serialId,
                unitCode: items.get(l.itemId)?.unitCode ?? '', sent: formatQuantity(l.sent),
            })),
        });
        const { movement } = await postStockMovementInTx(db, ctx, {
            id: movementId, kind: 'TRANSFER_OUT', warehouseId: fromWarehouseId, occurredAt, sourceKind: 'TRANSFER', sourceId: transfer.id,
            orderReference: stockTransferLabel(transfer.transferNumber), documentRef, commandId, commandHash,
            lines: allocatedLines(parts.map((p, i) => ({ ...p, sourceLineId: lineIds[lineOf[i]] })), 'OUT'),
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_TRANSFER_DISPATCHED', entityType: 'ErpStockTransfer', entityId: transfer.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_transfer_dispatched', transferNumber: transfer.transferNumber, fromWarehouseId, toWarehouseId,
                lineCount: sent.length, movementId, movementNumber: movement.movementNumber,
            },
        });
        return { transfer: await transferViewInTx(db, ctx, transfer.id), movement: stockMovementView(movement), replayed: false };
    });
}

export interface StockTransferReceiptLineRequest {
    transferLineId: string;
    /** A bin of the destination. */
    binId: string;
    /** In `unitId`, else in the base unit; everything still receivable when left out. */
    quantity?: string | null;
    unitId?: string | null;
}

export interface ReceiveErpStockTransferInput {
    lines: readonly StockTransferReceiptLineRequest[];
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

/** Put some or all of a transfer on hand at its destination. */
export async function receiveErpStockTransfer(ctx: RequestContext, transferId: string, input: ReceiveErpStockTransferInput): Promise<StockTransferAnswer> {
    await assertErpInventory(ctx, 'warehouse', 'ErpStockTransfer', transferId);
    const commandId = assertStockCommandId(input.commandId);
    const lines = askedLines(input.lines);
    const documentRef = cleanStockReference('documentRef', input.documentRef);
    const asked = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({
        act: 'TRANSFER_IN', transferId, documentRef, occurredAt: input.occurredAt ?? null,
        lines: lines.map((l) => ({ transferLineId: l.transferLineId, binId: l.binId, quantity: l.quantity ?? null, unitId: l.unitId ?? null })),
    });
    return runStockTx(ctx, async (db) => {
        // What was sent never changes, so the items to lock are read first.
        const named = await readTransferInTx(db, ctx, transferId);
        const { toWarehouseId, dispatchedAt } = named.transfer;
        const wanted = new Set(lines.map((l) => l.transferLineId));
        const itemIds = named.lines.filter((l) => wanted.has(l.id)).map((l) => l.itemId);
        await lockStockInTx(db, ctx, { warehouseIds: [toWarehouseId], itemIds });
        await lockTransferInTx(db, ctx, named.transfer.id);
        const prior = await findStockReplay(db, ctx, commandId, commandHash);
        if (prior) return { transfer: await transferViewInTx(db, ctx, named.transfer.id), movement: stockMovementView(prior), replayed: true };
        assertStockWritesActive();
        const now = await readTransferInTx(db, ctx, named.transfer.id);
        const byId = new Map(now.lines.map((l) => [l.id, { line: l, left: breakdownOf(l, now.exceptions).receivable }]));
        const items = await readStockItemsInTx(db, ctx, itemIds);
        const bins = await readStockBinsInTx(db, ctx, toWarehouseId, lines.map((l) => l.binId));
        if ([...bins.values()].some((b) => !b.active)) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
        const arriving = lines.map((ask): StockLineInput => {
            const place = byId.get(ask.transferLineId);
            const item = place ? items.get(place.line.itemId) : undefined;
            if (!place || !item) throw notFound('Transfer line not found.');
            const quantity =
                ask.quantity == null && ask.unitId == null
                    ? { base: place.left, text: formatQuantity(place.left), unitCode: item.unitCode }
                    : enteredQuantity(item, ask.quantity, ask.unitId);
            if (quantity.base > place.left || quantity.base <= BigInt(0)) {
                throw new ConflictError('No more than what is still on its way can arrive or be missing.', {
                    reason: 'ERP_STOCK_TRANSFER_EXCEEDED', transferLineId: place.line.id, itemSku: place.line.itemSku, receivable: formatQuantity(place.left),
                });
            }
            // What one line takes is not on its way for the next.
            place.left -= quantity.base;
            return {
                itemId: place.line.itemId, binId: ask.binId, lotId: place.line.lotId, serialId: place.line.serialId, onHandDelta: quantity.base,
                reservedDelta: BigInt(0), quantityText: quantity.text, unitCode: quantity.unitCode, sourceLineId: place.line.id,
            };
        });
        // "Now" is not before the dispatch, whatever two clocks say.
        const occurredAt = input.occurredAt || asked > dispatchedAt ? asked : dispatchedAt;
        const { movement } = await postStockMovementInTx(db, ctx, {
            kind: 'TRANSFER_IN', warehouseId: toWarehouseId, occurredAt, sourceKind: 'TRANSFER', sourceId: now.transfer.id,
            orderReference: stockTransferLabel(now.transfer.transferNumber), documentRef, commandId, commandHash, lines: arriving,
        });
        const transfer = await transferViewInTx(db, ctx, now.transfer.id);
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_TRANSFER_RECEIVED', entityType: 'ErpStockTransfer', entityId: transfer.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_transfer_received', transferNumber: transfer.transferNumber, warehouseId: toWarehouseId,
                status: transfer.status, lineCount: arriving.length, movementId: movement.id, movementNumber: movement.movementNumber,
            },
        });
        return { transfer, movement: stockMovementView(movement), replayed: false };
    });
}

// ─── Reading ──────────────────────────────────────────────────────────────

export interface StockTransferListQuery {
    /** Either end. */
    warehouseId?: string;
    itemId?: string;
    status?: StockTransferStatus;
    /** Only those with something still on its way. */
    open?: boolean;
    cursor?: string;
    pageSize?: number;
}

/** Transfers, newest first, without their lines. */
export async function listErpStockTransfers(ctx: RequestContext, query: StockTransferListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockTransfer', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpStockTransfer.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.warehouseId ? { OR: [{ fromWarehouseId: query.warehouseId }, { toWarehouseId: query.warehouseId }] } : {}),
                ...(query.itemId ? { lines: { some: { itemId: query.itemId } } } : {}),
                ...(query.status ? { status: query.status } : query.open ? { status: { not: 'COMPLETED' as const } } : {}),
            },
            orderBy: { transferNumber: 'desc' },
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: { ...TRANSFER_SELECT, _count: { select: { exceptions: { where: { state: 'OPEN' } } } } },
        });
        const items = rows.slice(0, take).map(({ _count, ...row }) => ({ ...transferRowView(row), openExceptions: _count.exceptions }));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** One transfer: where every unit is, its exceptions, and its movements in both warehouses. */
export async function getErpStockTransfer(ctx: RequestContext, transferId: string): Promise<StockTransferView> {
    await assertErpInventory(ctx, 'view', 'ErpStockTransfer', transferId);
    return runInTenantContext(ctx, (db) => transferViewInTx(db, ctx, transferId));
}
