/**
 * The stock of a sales order (Inflect Business P25.3a): held for its lines,
 * let go, sent out, and taken back. Every act is a movement of the one stock
 * journal naming the order (`sourceKind: SALES_ORDER`) and takes
 * `erp_inventory.warehouse` and a command id: the same id and content answers
 * the movement already written.
 *
 * Rules a careless edit undoes:
 * - An order sends out only what it holds. Reserving is its single way to
 *   stock, so the last unit is won or lost there, under the item's lock, and
 *   a dispatch cannot take stock somebody else was promised.
 * - A reservation may be partial: what is free is held, and the order's own
 *   lines say what nothing is held for. Nothing free at all is a refusal.
 * - `CUSTOMER_RETURN` and `UNDELIVERED_RETURN` are two acts. A customer brings
 *   back what was delivered; a parcel nobody took comes back undelivered, is
 *   never counted as delivered, and may be sent again. Both are taken back on
 *   a CLOSED order too, which holds and sends nothing more.
 * - The figures checked here are read under the locks in the journal's order
 *   (items, warehouse, then the order's row); the trigger
 *   `erp_sales_order_apply_line` refuses again whatever got past.
 *
 * @module usecases/erp/sales-order-stock
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { formatQuantity } from '@/lib/erp/quantity';
import { ERP_SALES_ORDER_OPEN, ERP_SALES_ORDER_TAKES_BACK, salesLineOutstanding, salesOrderLabel, takeReserved, type HeldReservation } from '@/lib/erp/sales-orders';
import { stockCodeOf, stockDayOf, type StockMovementKind } from '@/lib/erp/stock';
import {
    allocatedLines,
    allocateLinesInTx,
    arrivalLinesInTx,
    arrivingUnits,
    askedLines,
    enteredQuantity,
    ERP_STOCK_BALANCES_MAX,
    invalidStockField,
    openReservationQuantity,
    readStockBinsInTx,
    readStockItemsInTx,
    readStockReservationsInTx,
    reservationLines,
    stockPairKey,
    type StockItem,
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
import { cleanOccurredAt, cleanStockReference } from './stock-movements';
import { openReservedByLineInTx, readSalesOrderInTx, salesOrderViewInTx, type ErpSalesOrderView, type SalesOrderLine, type SalesOrderRow } from './sales-orders';
import { assertErpInventory, erpFingerprint, erpStaleVersion } from './policy';

const ZERO = BigInt(0);

export interface SalesOrderStockAnswer { movement: StockMovementView; order: ErpSalesOrderView; replayed: boolean }

interface OrderAct {
    kind: StockMovementKind;
    commandId: string;
    /** What was asked, spelled one way: two answers to one command are told apart by it. */
    asked: Record<string, unknown>;
    occurredAt?: string | null;
    documentRef?: string | null;
}

interface OrderInHand { order: SalesOrderRow; lines: ReadonlyMap<string, SalesOrderLine>; items: ReadonlyMap<string, StockItem>; occurredAt: Date }

/** The steps every act shares: the locks in their one order, the replay, then the lines. */
async function actOnOrder(
    ctx: RequestContext,
    orderId: string,
    act: OrderAct,
    linesOf: (db: PrismaTx, hand: OrderInHand) => Promise<StockLineInput[]>,
): Promise<SalesOrderStockAnswer> {
    await assertErpInventory(ctx, 'warehouse', 'ErpSalesOrder', orderId);
    const commandId = assertStockCommandId(act.commandId);
    const documentRef = cleanStockReference('documentRef', act.documentRef);
    const occurredAt = cleanOccurredAt(act.occurredAt, new Date());
    const commandHash = erpFingerprint({ act: `SALES_ORDER_${act.kind}`, orderId, documentRef, occurredAt: act.occurredAt ?? null, ...act.asked });
    return runStockTx(ctx, async (db) => {
        // Which items and warehouse to lock is read first; an order says one thing from its confirmation on.
        const said = await readSalesOrderInTx(db, ctx, orderId);
        const itemIds = said.lines.map((l) => l.itemId);
        await lockStockInTx(db, ctx, { warehouseIds: [said.order.warehouseId], itemIds });
        await db.$queryRawUnsafe<{ id: string }[]>('SELECT "id" FROM "ErpSalesOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, orderId);
        const answer = async (movement: StockMovementRow, replayed: boolean): Promise<SalesOrderStockAnswer> =>
            ({ movement: stockMovementView(movement), order: await salesOrderViewInTx(db, ctx, orderId), replayed });
        const prior = await findStockReplay(db, ctx, commandId, commandHash);
        if (prior) return answer(prior, true);
        assertStockWritesActive();
        const { order, lines } = await readSalesOrderInTx(db, ctx, orderId);
        const open = act.kind === 'CUSTOMER_RETURN' || act.kind === 'UNDELIVERED_RETURN' ? ERP_SALES_ORDER_TAKES_BACK : ERP_SALES_ORDER_OPEN;
        if (!open.includes(order.status)) {
            throw new ConflictError('No stock moves for this sales order now.', { reason: 'ERP_SALES_ORDER_NOT_OPEN', status: order.status });
        }
        // A draft edited and confirmed between the two reads: the locks taken were for other goods.
        if (order.revision !== said.order.revision) throw erpStaleVersion('sales order', await salesOrderViewInTx(db, ctx, orderId));
        const hand: OrderInHand = { order, lines: new Map(lines.map((l) => [l.id, l])), items: await readStockItemsInTx(db, ctx, itemIds), occurredAt };
        const { movement, replayed } = await postStockMovementInTx(db, ctx, {
            kind: act.kind, warehouseId: order.warehouseId, occurredAt, sourceKind: 'SALES_ORDER', sourceId: order.id,
            orderReference: order.customerOrderRef ?? salesOrderLabel(order.orderNumber), documentRef, commandId, commandHash,
            lines: await linesOf(db, hand),
        });
        return answer(movement, replayed);
    });
}

function lineOf(hand: OrderInHand, lineId: string): { line: SalesOrderLine; item: StockItem } {
    const line = hand.lines.get(lineId);
    const item = line && hand.items.get(line.itemId);
    if (!line || !item) throw notFound('Sales order line not found.');
    return { line, item };
}

const codesKey = (codes: readonly string[] | null | undefined): string[] => (codes ?? []).map((c) => stockCodeOf(c) ?? c);
const codeKey = (code: string | null | undefined): string | null => stockCodeOf(code) ?? code ?? null;

// ─── Holding and letting go ───────────────────────────────────────────────

export interface SalesReservationLine {
    lineId: string;
    /** In `unitId`, else in the item's own unit; everything the line still needs where left out. */
    quantity?: string | null;
    unitId?: string | null;
    /** Only from this bin, this lot or these units; the soonest expiry anywhere free otherwise. */
    binId?: string | null;
    lotCode?: string | null;
    serialCodes?: readonly string[] | null;
}

/** Hold free stock for the order: for the lines named, or for every line that still needs some. */
export async function reserveErpSalesOrder(
    ctx: RequestContext, orderId: string, input: { lines?: readonly SalesReservationLine[]; commandId: string },
): Promise<SalesOrderStockAnswer> {
    const named = input.lines === undefined ? null : askedLines(input.lines);
    const asked = {
        lines: named?.map((l) => ({
            lineId: l.lineId, quantity: l.quantity ?? null, unitId: l.unitId ?? null, binId: l.binId ?? null,
            lotCode: codeKey(l.lotCode), serialCodes: codesKey(l.serialCodes),
        })) ?? null,
    };
    return actOnOrder(ctx, orderId, { kind: 'RESERVATION', commandId: input.commandId, asked }, async (db, hand) => {
        const reserved = await openReservedByLineInTx(db, ctx, orderId);
        const left = new Map([...hand.lines.values()].map((l) => [l.id, salesLineOutstanding(l) - (reserved.get(l.id) ?? ZERO)]));
        const wanted: readonly SalesReservationLine[] = named ?? [...hand.lines.keys()].filter((id) => (left.get(id) ?? ZERO) > ZERO).map((lineId) => ({ lineId }));
        if (wanted.length === 0) throw new ConflictError('Everything the sales order still has to send is reserved.', { reason: 'ERP_SALES_ORDER_NOTHING_TO_RESERVE' });
        const requests = wanted.map((ask) => {
            const { line, item } = lineOf(hand, ask.lineId);
            const free = left.get(line.id) ?? ZERO;
            const codes = ask.serialCodes ?? [];
            const quantity = ask.quantity ?? (codes.length > 0 ? String(codes.length) : formatQuantity(free));
            const unitId = ask.quantity == null ? null : ask.unitId;
            const base = free <= ZERO && ask.quantity == null ? ZERO : enteredQuantity(item, quantity, unitId).base;
            if (base <= ZERO || base > free) {
                throw new ConflictError('More would be reserved than the sales order still has to send.', {
                    reason: 'ERP_SALES_ORDER_OVER_RESERVED', lineId: line.id, unreserved: formatQuantity(free),
                });
            }
            left.set(line.id, free - base);
            return { itemId: line.itemId, quantity, unitId, binId: ask.binId, lotCode: ask.lotCode, serialCodes: ask.serialCodes, sourceLineId: line.id };
        });
        const parts = await allocateLinesInTx(db, ctx, {
            warehouseId: hand.order.warehouseId, day: stockDayOf(hand.occurredAt), items: hand.items, lines: requests, partial: true,
        });
        if (parts.length === 0) throw new ConflictError('There is not that much free stock.', { reason: 'ERP_STOCK_INSUFFICIENT', available: '0' });
        return allocatedLines(parts, 'RESERVED');
    });
}

/** Everything the order still holds, or a refusal where there is more than one read takes. */
async function heldInTx(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const rows = await db.erpStockReservation.findMany({
        where: { tenantId: ctx.tenantId, sourceKind: 'SALES_ORDER', sourceId: orderId },
        select: { id: true, sourceLineId: true, lotId: true, quantity: true, consumed: true, released: true },
        orderBy: { createdAt: 'asc' }, take: ERP_STOCK_BALANCES_MAX + 1,
    });
    if (rows.length > ERP_STOCK_BALANCES_MAX) {
        throw new ConflictError('The sales order holds stock in too many places. Name the reservations.', { reason: 'ERP_SALES_ORDER_TOO_MANY_RESERVATIONS' });
    }
    const held = rows.filter((r) => openReservationQuantity(r) > ZERO);
    const expiry = new Map((await db.erpStockLot.findMany({
        where: { tenantId: ctx.tenantId, id: { in: held.flatMap((r) => r.lotId ?? []) }, expiryDay: { not: null } },
        select: { id: true, expiryDay: true }, take: ERP_STOCK_BALANCES_MAX,
    })).flatMap((l) => (l.expiryDay ? [[l.id, dateAsDay(l.expiryDay)] as const] : [])));
    return held.map((r) => ({ id: r.id, lineId: r.sourceLineId, open: openReservationQuantity(r), expiryDay: (r.lotId && expiry.get(r.lotId)) || null }));
}

/** The named reservations, which must be this order's own. */
async function ownReservationsInTx(db: PrismaTx, ctx: RequestContext, orderId: string, uses: readonly StockReservationUse[]) {
    const rows = await readStockReservationsInTx(db, ctx, uses);
    if (rows.some((r) => r.sourceKind !== 'SALES_ORDER' || r.sourceId !== orderId)) throw notFound('Reservation not found.');
    return rows;
}

const nothingReserved = () => new ConflictError('Nothing is reserved for this sales order.', { reason: 'ERP_SALES_ORDER_NOTHING_RESERVED' });
const usesKey = (uses: readonly StockReservationUse[] | null) => uses?.map((u) => ({ reservationId: u.reservationId, quantity: u.quantity ?? null })) ?? null;

/** Let go of what is held: the reservations named, whole or in part, or all of them. */
export async function releaseErpSalesOrder(
    ctx: RequestContext, orderId: string, input: { reservations?: readonly StockReservationUse[]; commandId: string },
): Promise<SalesOrderStockAnswer> {
    const named = input.reservations === undefined ? null : askedLines(input.reservations, 'reservations');
    return actOnOrder(ctx, orderId, { kind: 'RELEASE', commandId: input.commandId, asked: { reservations: usesKey(named) } }, async (db, hand) => {
        const uses = named ?? (await heldInTx(db, ctx, orderId)).map((r) => ({ reservationId: r.id }));
        if (uses.length === 0) throw nothingReserved();
        return reservationLines(hand.items, await ownReservationsInTx(db, ctx, orderId, uses), uses, 'RELEASED');
    });
}

// ─── Sending out ──────────────────────────────────────────────────────────

export interface DispatchErpSalesOrderInput {
    /** These reservations, whole or in part. */
    reservations?: readonly StockReservationUse[];
    /** Or this much of these lines, the soonest expiry held for each first. */
    lines?: readonly { lineId: string; quantity?: string | null; unitId?: string | null }[];
    /** The waybill or the protocol the goods left with. */
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

/** Send out what the order holds: everything, some reservations, or some of its lines. */
export async function dispatchErpSalesOrder(ctx: RequestContext, orderId: string, input: DispatchErpSalesOrderInput): Promise<SalesOrderStockAnswer> {
    if (input.reservations !== undefined && input.lines !== undefined) invalidStockField('lines', 'Name reservations or lines, not both.');
    const named = input.reservations === undefined ? null : askedLines(input.reservations, 'reservations');
    const lines = input.lines === undefined ? null : askedLines(input.lines);
    if (lines && new Set(lines.map((l) => l.lineId)).size !== lines.length) invalidStockField('lines', 'A line is named once.');
    const asked = { reservations: usesKey(named), lines: lines?.map((l) => ({ lineId: l.lineId, quantity: l.quantity ?? null, unitId: l.unitId ?? null })) ?? null };
    const act: OrderAct = { kind: 'DISPATCH', commandId: input.commandId, asked, occurredAt: input.occurredAt, documentRef: input.documentRef };
    return actOnOrder(ctx, orderId, act, async (db, hand) => {
        let uses: readonly StockReservationUse[];
        if (named) {
            uses = named;
        } else {
            const held = await heldInTx(db, ctx, orderId);
            uses = lines ? lines.flatMap((ask) => usesOfLine(hand, held, ask)) : held.map((r) => ({ reservationId: r.id }));
        }
        if (uses.length === 0) throw nothingReserved();
        return reservationLines(hand.items, await ownReservationsInTx(db, ctx, orderId, uses), uses, 'OUT');
    });
}

function usesOfLine(
    hand: OrderInHand,
    held: readonly (HeldReservation & { lineId: string | null })[],
    ask: { lineId: string; quantity?: string | null; unitId?: string | null },
): StockReservationUse[] {
    const { line, item } = lineOf(hand, ask.lineId);
    const mine = held.filter((r) => r.lineId === line.id);
    const reserved = mine.reduce((sum, r) => sum + r.open, ZERO);
    const wanted = ask.quantity == null ? reserved : enteredQuantity(item, ask.quantity, ask.unitId).base;
    const { uses, missing } = takeReserved(mine, wanted);
    if (missing > ZERO || uses.length === 0) {
        throw new ConflictError('That much is not reserved for the line.', { reason: 'ERP_SALES_ORDER_NOT_RESERVED', lineId: line.id, reserved: formatQuantity(reserved) });
    }
    return uses;
}

// ─── Taking back ──────────────────────────────────────────────────────────

export interface SalesReturnLine {
    lineId: string;
    /** Where the goods are put down: a quarantine bin keeps them from being sold on. */
    binId: string;
    /** In `unitId`, else in the item's own unit. Left out for serial numbers, which are counted. */
    quantity?: string | null;
    unitId?: string | null;
    lotCode?: string | null;
    serialCodes?: readonly string[] | null;
}

export interface SalesReturnInput {
    lines: readonly SalesReturnLine[];
    /** The return protocol, or any reference to it. */
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

async function takeBack(ctx: RequestContext, orderId: string, kind: 'CUSTOMER_RETURN' | 'UNDELIVERED_RETURN', input: SalesReturnInput): Promise<SalesOrderStockAnswer> {
    const lines = askedLines(input.lines);
    const asked = {
        lines: lines.map((l) => ({
            lineId: l.lineId, binId: l.binId, quantity: l.quantity ?? null, unitId: l.unitId ?? null,
            lotCode: codeKey(l.lotCode), serialCodes: codesKey(l.serialCodes),
        })),
    };
    return actOnOrder(ctx, orderId, { kind, commandId: input.commandId, asked, occurredAt: input.occurredAt, documentRef: input.documentRef }, async (db, hand) => {
        const bins = await readStockBinsInTx(db, ctx, hand.order.warehouseId, lines.map((l) => l.binId));
        if ([...bins.values()].some((b) => !b.active)) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
        // A lot that comes back is one that went out, so its expiry is known and nobody types it.
        const lotCodes = lines.flatMap((l) => stockCodeOf(l.lotCode) ?? []);
        const lots = new Map((await db.erpStockLot.findMany({
            where: { tenantId: ctx.tenantId, itemId: { in: [...hand.items.keys()] }, lotCode: { in: lotCodes } },
            select: { itemId: true, lotCode: true, expiryDay: true }, take: ERP_STOCK_BALANCES_MAX,
        })).map((l) => [stockPairKey(l.itemId, l.lotCode), l]));
        return arrivalLinesInTx(db, ctx, arrivingUnits(hand.items, lines.map((ask) => {
            const { line } = lineOf(hand, ask.lineId);
            const code = stockCodeOf(ask.lotCode);
            const lot = code === null ? null : lots.get(stockPairKey(line.itemId, code));
            if (lot === undefined) {
                throw new ConflictError('More would come back than went out on a line of the sales order.', { reason: 'ERP_SALES_ORDER_OVER_RETURN', lineId: line.id });
            }
            return {
                itemId: line.itemId, binId: ask.binId, quantity: ask.quantity, unitId: ask.unitId, lotCode: ask.lotCode,
                expiryDay: lot?.expiryDay ? dateAsDay(lot.expiryDay) : null, serialCodes: ask.serialCodes, sourceLineId: line.id,
            };
        })));
    });
}

/** Take back what a customer returns: only what was recorded as delivered. */
export async function returnErpSalesOrder(ctx: RequestContext, orderId: string, input: SalesReturnInput): Promise<SalesOrderStockAnswer> {
    return takeBack(ctx, orderId, 'CUSTOMER_RETURN', input);
}

/** Take back what was sent and never delivered. The order may send it again. */
export async function returnUndeliveredErpSalesOrder(ctx: RequestContext, orderId: string, input: SalesReturnInput): Promise<SalesOrderStockAnswer> {
    return takeBack(ctx, orderId, 'UNDELIVERED_RETURN', input);
}
