/**
 * Stock moved by hand (Inflect Business P25.2a): received, reserved,
 * released, dispatched and carried between bins, with no order behind it
 * (`sourceKind: DIRECT`). A receipt against an order, a transfer and an
 * order's dispatch are their own steps' and call the same writer.
 *
 * Every act takes `erp_inventory.warehouse` and a command id: the same id and
 * content answers the movement already written. Only free stock is reserved
 * or dispatched: on hand, in a storage bin, not expired, not reserved; the
 * soonest expiry leaves first unless a bin, a lot or a serial is named. A
 * dispatch may take a reservation's stock, free stock, or both. Carrying
 * stock between bins moves free stock whatever its bin and its expiry,
 * because that is how it reaches quarantine.
 *
 * The figures a request is checked against are read under the item's lock,
 * and the database refuses again whatever got past.
 *
 * @module usecases/erp/stock-movements
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { stockCodeOf, stockDayOf, type StockMovementKind } from '@/lib/erp/stock';
import {
    allocatedLines,
    allocateLinesInTx,
    askedLines,
    invalidStockField,
    readStockBinsInTx,
    readStockItemsInTx,
    readStockPlacesInTx,
    readStockReservationsInTx,
    receiptLinesInTx,
    enteredQuantity,
    reservationLines,
    type StockAllocationRequest,
    type StockReceiptLineRequest,
    type StockReservationUse,
} from './stock-lines';
import {
    assertStockCommandId,
    assertStockWritesActive,
    findStockReplay,
    lockStockInTx,
    postStockMovementInTx,
    runStockTx,
    stockMovementView,
    type StockLineInput,
    type StockMovementRow,
    type StockMovementView,
} from './stock-journal';
import { assertErpInventory, erpFingerprint, isErpRecordId } from './policy';

export interface StockMovementAnswer { movement: StockMovementView; replayed: boolean }

/** A reference typed by a person: one line, up to 100 characters. */
export function cleanStockReference(field: string, raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const text = sanitizePlainText(raw).replace(/\s+/g, ' ').trim();
    if (text === '') return null;
    if (text.length > 100) invalidStockField(field, 'A reference is at most 100 characters.');
    return text;
}

/** When something happened: now, or an earlier moment that was named. */
export function cleanOccurredAt(raw: string | null | undefined, now: Date): Date {
    if (raw === undefined || raw === null) return now;
    const at = new Date(raw);
    if (Number.isNaN(at.getTime())) invalidStockField('occurredAt', 'A time is an ISO 8601 instant.');
    if (at.getTime() > now.getTime()) invalidStockField('occurredAt', 'A movement is not in the future.');
    return at;
}

/** Canonical where two spellings mean the same: a code's case, an absent field. */
function askedKey(line: StockAllocationRequest | StockReceiptLineRequest): Record<string, unknown> {
    const { itemId, binId, quantity, unitId, lotCode, serialCodes } = line;
    return {
        itemId, binId: binId ?? null, quantity: quantity ?? null, unitId: unitId ?? null,
        lotCode: stockCodeOf(lotCode) ?? lotCode ?? null, serialCodes: (serialCodes ?? []).map((c) => stockCodeOf(c) ?? c),
        expiryDay: 'expiryDay' in line ? (line.expiryDay ?? null) : null,
    };
}

const useKey = (u: StockReservationUse): Record<string, unknown> => ({ reservationId: u.reservationId, quantity: u.quantity ?? null });

interface DirectAct {
    kind: StockMovementKind;
    warehouseId: string;
    commandId: string;
    commandHash: string;
    occurredAt: Date;
    orderReference?: string | null;
    documentRef?: string | null;
}

/** The steps every direct act shares, in the order the writer's locks ask for. */
async function moveInTx(
    db: PrismaTx,
    ctx: RequestContext,
    act: DirectAct,
    itemIds: readonly string[],
    linesOf: (items: Awaited<ReturnType<typeof readStockItemsInTx>>) => Promise<StockLineInput[]>,
): Promise<StockMovementAnswer> {
    await lockStockInTx(db, ctx, { warehouseIds: [act.warehouseId], itemIds });
    const prior: StockMovementRow | null = await findStockReplay(db, ctx, act.commandId, act.commandHash);
    if (prior) return { movement: stockMovementView(prior), replayed: true };
    assertStockWritesActive();
    const items = await readStockItemsInTx(db, ctx, itemIds);
    const { movement, replayed } = await postStockMovementInTx(db, ctx, {
        ...act, sourceKind: 'DIRECT', sourceId: null, lines: await linesOf(items),
    });
    return { movement: stockMovementView(movement), replayed };
}

async function assertWarehouseAct(ctx: RequestContext, warehouseId: string): Promise<void> {
    await assertErpInventory(ctx, 'warehouse', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
}

export interface ReceiveErpStockInput {
    warehouseId: string;
    lines: readonly StockReceiptLineRequest[];
    /** The delivery note or any reference of the supplier's. */
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

/** Put goods on hand with no order behind them. */
export async function receiveErpStock(ctx: RequestContext, input: ReceiveErpStockInput): Promise<StockMovementAnswer> {
    await assertWarehouseAct(ctx, input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const lines = askedLines(input.lines).map((l) => ({ ...l, sourceLineId: null }));
    const documentRef = cleanStockReference('documentRef', input.documentRef);
    const occurredAt = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({
        act: 'RECEIPT', warehouseId: input.warehouseId, documentRef, occurredAt: input.occurredAt ?? null, lines: lines.map(askedKey),
    });
    return runStockTx(ctx, (db) =>
        moveInTx(
            db, ctx, { kind: 'RECEIPT', warehouseId: input.warehouseId, commandId, commandHash, occurredAt, documentRef }, lines.map((l) => l.itemId),
            (items) => receiptLinesInTx(db, ctx, { warehouseId: input.warehouseId, items, lines }),
        ),
    );
}

export interface ReserveErpStockInput {
    warehouseId: string;
    lines: readonly StockAllocationRequest[];
    /** Whom it is held for, in the caller's words. */
    orderReference?: string | null;
    commandId: string;
}

/** Hold free stock. Each line of the movement is one reservation. */
export async function reserveErpStock(ctx: RequestContext, input: ReserveErpStockInput): Promise<StockMovementAnswer> {
    await assertWarehouseAct(ctx, input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const lines = askedLines(input.lines).map((l) => ({ ...l, sourceLineId: null }));
    const orderReference = cleanStockReference('orderReference', input.orderReference);
    const commandHash = erpFingerprint({ act: 'RESERVATION', warehouseId: input.warehouseId, orderReference, lines: lines.map(askedKey) });
    const now = new Date();
    return runStockTx(ctx, (db) =>
        moveInTx(
            db, ctx, { kind: 'RESERVATION', warehouseId: input.warehouseId, commandId, commandHash, occurredAt: now, orderReference }, lines.map((l) => l.itemId),
            async (items) =>
                allocatedLines(await allocateLinesInTx(db, ctx, { warehouseId: input.warehouseId, day: stockDayOf(now), items, lines }), 'RESERVED'),
        ),
    );
}

export interface ReleaseErpStockInput {
    warehouseId: string;
    reservations: readonly StockReservationUse[];
    commandId: string;
}

/** The named reservations, all direct ones of this warehouse. An order's is released by its order. */
async function directReservations(db: PrismaTx, ctx: RequestContext, warehouseId: string, uses: readonly StockReservationUse[]) {
    const rows = await readStockReservationsInTx(db, ctx, uses);
    if (rows.some((r) => r.warehouseId !== warehouseId)) throw notFound('Reservation not found.');
    if (rows.some((r) => r.sourceKind === 'SALES_ORDER')) {
        throw new ConflictError('That reservation belongs to a sales order.', { reason: 'ERP_STOCK_RESERVATION_INVALID' });
    }
    return rows;
}

/** Give held stock back to what is free. */
export async function releaseErpStock(ctx: RequestContext, input: ReleaseErpStockInput): Promise<StockMovementAnswer> {
    await assertWarehouseAct(ctx, input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const uses = askedLines(input.reservations, 'reservations');
    const commandHash = erpFingerprint({ act: 'RELEASE', warehouseId: input.warehouseId, reservations: uses.map(useKey) });
    return runStockTx(ctx, async (db) => {
        // Read once for the items to lock, then again under the locks.
        const named = await directReservations(db, ctx, input.warehouseId, uses);
        return moveInTx(
            db, ctx, { kind: 'RELEASE', warehouseId: input.warehouseId, commandId, commandHash, occurredAt: new Date() }, named.map((r) => r.itemId),
            async (items) => reservationLines(items, await directReservations(db, ctx, input.warehouseId, uses), uses, 'RELEASED'),
        );
    });
}

export interface DispatchErpStockInput {
    warehouseId: string;
    /** Held stock that leaves now. */
    reservations?: readonly StockReservationUse[];
    /** Free stock that leaves now. */
    lines?: readonly StockAllocationRequest[];
    orderReference?: string | null;
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

/** Take stock out: what reservations hold, free stock, or both. */
export async function dispatchErpStock(ctx: RequestContext, input: DispatchErpStockInput): Promise<StockMovementAnswer> {
    await assertWarehouseAct(ctx, input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const uses = input.reservations?.length ? askedLines(input.reservations, 'reservations') : [];
    const lines = input.lines?.length || uses.length === 0 ? askedLines(input.lines).map((l) => ({ ...l, sourceLineId: null })) : [];
    const orderReference = cleanStockReference('orderReference', input.orderReference);
    const documentRef = cleanStockReference('documentRef', input.documentRef);
    const occurredAt = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({
        act: 'DISPATCH', warehouseId: input.warehouseId, orderReference, documentRef, occurredAt: input.occurredAt ?? null,
        reservations: uses.map(useKey), lines: lines.map(askedKey),
    });
    return runStockTx(ctx, async (db) => {
        const named = uses.length > 0 ? await directReservations(db, ctx, input.warehouseId, uses) : [];
        return moveInTx(
            db, ctx, { kind: 'DISPATCH', warehouseId: input.warehouseId, commandId, commandHash, occurredAt, orderReference, documentRef },
            [...named.map((r) => r.itemId), ...lines.map((l) => l.itemId)],
            async (items) => {
                const held = uses.length > 0 ? reservationLines(items, await directReservations(db, ctx, input.warehouseId, uses), uses, 'OUT') : [];
                const free = lines.length > 0 ? await allocateLinesInTx(db, ctx, { warehouseId: input.warehouseId, day: stockDayOf(occurredAt), items, lines }) : [];
                return [...held, ...allocatedLines(free, 'OUT')];
            },
        );
    });
}

export interface StockRelocationLineRequest {
    itemId: string;
    fromBinId: string;
    toBinId: string;
    quantity?: string | null;
    unitId?: string | null;
    /** Required where the item is kept in lots. */
    lotCode?: string | null;
    /** Required where the item is kept by serial number. */
    serialCodes?: readonly string[] | null;
}

export interface RelocateErpStockInput {
    warehouseId: string;
    lines: readonly StockRelocationLineRequest[];
    commandId: string;
}

/** Carry free stock between bins of one warehouse, quarantine included. */
export async function relocateErpStock(ctx: RequestContext, input: RelocateErpStockInput): Promise<StockMovementAnswer> {
    await assertWarehouseAct(ctx, input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const lines = askedLines(input.lines);
    if (lines.some((l) => l.fromBinId === l.toBinId)) invalidStockField('toBinId', 'Stock is carried to another bin.');
    const commandHash = erpFingerprint({
        act: 'RELOCATION', warehouseId: input.warehouseId,
        lines: lines.map((l) => ({ ...askedKey({ ...l, binId: l.fromBinId }), toBinId: l.toBinId })),
    });
    return runStockTx(ctx, (db) =>
        moveInTx(
            db, ctx, { kind: 'RELOCATION', warehouseId: input.warehouseId, commandId, commandHash, occurredAt: new Date() }, lines.map((l) => l.itemId),
            async (items) => {
                const bins = await readStockBinsInTx(db, ctx, input.warehouseId, lines.flatMap((l) => [l.fromBinId, l.toBinId]));
                if (lines.some((l) => !bins.get(l.toBinId)?.active)) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
                const places = await readStockPlacesInTx(db, ctx, input.warehouseId, lines.map((l) => l.itemId));
                return lines.flatMap((line) => {
                    const item = items.get(line.itemId);
                    if (!item) throw notFound('Item not found.');
                    const lotCode = stockCodeOf(line.lotCode);
                    if ((item.tracking === 'LOT') !== (lotCode !== null)) {
                        invalidStockField('lotCode', 'Name the lot exactly where the item is kept in lots.');
                    }
                    const serials = (line.serialCodes ?? []).map((c) => stockCodeOf(c));
                    if ((item.tracking === 'SERIAL') !== serials.length > 0) {
                        invalidStockField('serialCodes', 'Name the serial numbers exactly where the item is kept by them.');
                    }
                    return (serials.length > 0 ? serials : [null]).flatMap((serialCode) => {
                        const place = places.find(
                            (p) => p.itemId === item.id && p.binId === line.fromBinId && p.lotCode === lotCode && p.serialCode === serialCode,
                        );
                        const quantity = serialCode === null ? enteredQuantity(item, line.quantity, line.unitId) : enteredQuantity(item, '1', null);
                        if (!place || place.onHand - place.reserved < quantity.base) {
                            throw new ConflictError('There is not that much free stock.', { reason: 'ERP_STOCK_INSUFFICIENT', itemId: item.id, itemSku: item.sku });
                        }
                        const line2 = (binId: string, onHandDelta: bigint): StockLineInput => ({
                            itemId: item.id, binId, lotId: place.lotId, serialId: place.serialId, onHandDelta, reservedDelta: BigInt(0),
                            quantityText: quantity.text, unitCode: quantity.unitCode,
                        });
                        return [line2(line.fromBinId, -quantity.base), line2(line.toBinId, quantity.base)];
                    });
                });
            },
        ),
    );
}
