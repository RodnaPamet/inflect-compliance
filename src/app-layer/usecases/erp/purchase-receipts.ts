/**
 * What a supplier delivers against a purchase order, and what goes back
 * (Inflect Business P25.2a2).
 *
 * Both are stock movements with the order as their source, written by the one
 * stock writer; the database moves each order line's received and returned
 * quantities, and the order's status, with the movement's lines. So an order
 * says what the journal says, and a delivery recorded by mistake is undone as
 * any movement is: prepared by one person, approved by another
 * (`stock-corrections.ts`), which takes it off the order again.
 *
 * A delivery may bring part of an order, split one line over several lots or
 * bins, and count in any unit the item is counted in. It never brings a line
 * over what was ordered plus the workspace's tolerance: it is refused, never
 * trimmed. What goes back leaves from the bin, lot or serial number it is in,
 * quarantined and expired stock too, and only what this order brought in.
 *
 * @module usecases/erp/purchase-receipts
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { stockCodeOf } from '@/lib/erp/stock';
import { formatQuantity } from '@/lib/erp/quantity';
import {
    planPurchaseReceipt,
    planSupplierReturn,
    purchaseOrderLabel,
    type PurchaseReceiptRefusal,
    type SupplierReturnRefusal,
} from '@/lib/erp/purchasing';
import { lockPurchaseOrderInTx, purchaseOrderViewInTx, readPurchaseOrderInTx, type ErpPurchaseOrderView } from './purchase-orders';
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
import { allocatedLines, arrivingUnits, askedLines, invalidStockField, namedPartsInTx, readStockItemsInTx, receiptLinesInTx, type StockItem } from './stock-lines';
import { cleanOccurredAt, cleanStockReference } from './stock-movements';
import { assertErpInventory, erpFingerprint } from './policy';

/** The most movement lines of one order a return is checked against. */
const RECEIVED_UNITS_MAX = 5000;

interface OrderLineMove {
    orderLineId: string;
    binId: string;
    /** In `unitId`, else in the item's own unit. Left out for serial numbers, which are counted. */
    quantity?: string | null;
    unitId?: string | null;
    lotCode?: string | null;
    serialCodes?: readonly string[] | null;
}

export interface ErpPurchaseReceiptLineRequest extends OrderLineMove {
    /** The lot's last good day: required exactly where the item's rule tracks it. */
    expiryDay?: string | null;
}

interface OrderMoveInput<T> {
    lines: readonly T[];
    /** The waybill or the delivery note. */
    documentRef?: string | null;
    occurredAt?: string | null;
    commandId: string;
}

export interface ErpPurchaseMovementAnswer { movement: StockMovementView; order: ErpPurchaseOrderView; replayed: boolean }

type OrderNow = Awaited<ReturnType<typeof readPurchaseOrderInTx>>;
type NamedLine<T> = T & { itemId: string; sourceLineId: string };

function unknownLine(orderLineId: string): never {
    throw badRequest('Every line names a line of this purchase order.', { reason: 'ERP_PURCHASE_ORDER_LINE_UNKNOWN', orderLineId });
}

/** What was asked, in one spelling: a repeat of it is the same command. */
function askedKey(line: ErpPurchaseReceiptLineRequest): Record<string, unknown> {
    return {
        orderLineId: line.orderLineId, binId: line.binId, quantity: line.quantity ?? null, unitId: line.unitId ?? null,
        lotCode: stockCodeOf(line.lotCode) ?? line.lotCode ?? null, expiryDay: line.expiryDay ?? null,
        serialCodes: (line.serialCodes ?? []).map((c) => stockCodeOf(c) ?? c),
    };
}

/** An order's lines as the pure plan reads them. */
function progressOf(now: OrderNow) {
    return now.lines.map((l) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, baseQuantity: l.baseQuantity.toFixed(),
        receivedQuantity: l.receivedQuantity.toFixed(), returnedQuantity: l.returnedQuantity.toFixed(),
    }));
}

/**
 * The steps both acts share, taking the locks in the journal's order: the
 * items and the warehouse, then the order, then the movement number.
 */
async function moveOnOrder<T extends ErpPurchaseReceiptLineRequest>(
    ctx: RequestContext,
    orderId: string,
    kind: 'RECEIPT' | 'SUPPLIER_RETURN',
    input: OrderMoveInput<T>,
    linesOf: (db: PrismaTx, now: OrderNow, items: ReadonlyMap<string, StockItem>, lines: NamedLine<T>[]) => Promise<StockLineInput[]>,
): Promise<ErpPurchaseMovementAnswer> {
    await assertErpInventory(ctx, 'warehouse', 'ErpPurchaseOrder', orderId);
    const commandId = assertStockCommandId(input.commandId);
    const asked = askedLines(input.lines);
    const documentRef = cleanStockReference('documentRef', input.documentRef);
    const occurredAt = cleanOccurredAt(input.occurredAt, new Date());
    const commandHash = erpFingerprint({
        act: `PURCHASE_ORDER_${kind}`, orderId, documentRef, occurredAt: input.occurredAt ?? null, lines: asked.map(askedKey),
    });
    return runStockTx(ctx, async (db) => {
        // Read once for what to lock. An order that can still change its lines
        // takes no movement, so what is read again under the locks is the same.
        const named = await readPurchaseOrderInTx(db, ctx, orderId);
        const itemOfLine = new Map(named.lines.map((l) => [l.id, l.itemId]));
        const lines = asked.map((l): NamedLine<T> => ({ ...l, itemId: itemOfLine.get(l.orderLineId) ?? unknownLine(l.orderLineId), sourceLineId: l.orderLineId }));
        const itemIds = lines.map((l) => l.itemId);
        await lockStockInTx(db, ctx, { warehouseIds: [named.order.warehouseId], itemIds });
        await lockPurchaseOrderInTx(db, ctx, orderId);
        const prior = await findStockReplay(db, ctx, commandId, commandHash);
        if (prior) return { movement: stockMovementView(prior), order: await purchaseOrderViewInTx(db, ctx, orderId), replayed: true };
        assertStockWritesActive();

        const now = await readPurchaseOrderInTx(db, ctx, orderId);
        const { order } = now;
        const stockLines = await linesOf(db, now, await readStockItemsInTx(db, ctx, itemIds), lines);
        const { movement, replayed } = await postStockMovementInTx(db, ctx, {
            kind, warehouseId: order.warehouseId, occurredAt, sourceKind: 'PURCHASE_ORDER', sourceId: order.id,
            orderReference: purchaseOrderLabel(order.orderNumber), documentRef, commandId, commandHash, lines: stockLines,
        });
        const after = await purchaseOrderViewInTx(db, ctx, orderId);
        if (!replayed) {
            await logEvent(db, ctx, {
                action: kind === 'RECEIPT' ? 'ERP_PURCHASE_ORDER_DELIVERY_RECEIVED' : 'ERP_PURCHASE_ORDER_SENT_BACK',
                entityType: 'ErpPurchaseOrder', entityId: order.id,
                detailsJson: {
                    category: 'custom', event: kind === 'RECEIPT' ? 'erp_purchase_order_delivery_received' : 'erp_purchase_order_sent_back',
                    orderNumber: order.orderNumber, movementId: movement.id, movementNumber: movement.movementNumber,
                    fromStatus: order.status, toStatus: after.status, lineCount: movement.lineCount,
                },
            });
        }
        return { movement: stockMovementView(movement), order: after, replayed };
    });
}

function refuseMove(refusal: PurchaseReceiptRefusal | SupplierReturnRefusal, order: OrderNow['order']): never {
    switch (refusal.code) {
        case 'ORDER_NOT_RECEIVABLE':
            throw new ConflictError('Nothing can be received on this purchase order now.', { reason: 'ERP_PURCHASE_ORDER_NOT_OPEN', status: order.status });
        case 'OVER_RECEIPT':
            throw new ConflictError('More would be kept than was ordered.', {
                reason: 'ERP_PURCHASE_ORDER_OVER_RECEIPT', lineNo: refusal.lineNo, remaining: refusal.remaining, most: refusal.most,
            });
        case 'OVER_RETURN':
            throw new ConflictError('More would be sent back than was received and kept.', {
                reason: 'ERP_PURCHASE_ORDER_OVER_RETURN', lineNo: refusal.lineNo, most: refusal.most,
            });
        case 'LINE_UNKNOWN':
            return unknownLine(refusal.lineId);
        case 'QUANTITY_INVALID':
        case 'NOTHING_DELIVERED':
        case 'NOTHING_RETURNED':
            return invalidStockField('quantity', 'A quantity is a positive number within its unit\'s decimals.');
    }
}

/** Put a delivery on hand against its order. The same command answers with the movement it wrote. */
export async function receiveErpPurchaseOrder(
    ctx: RequestContext, orderId: string, input: OrderMoveInput<ErpPurchaseReceiptLineRequest>,
): Promise<ErpPurchaseMovementAnswer> {
    return moveOnOrder(ctx, orderId, 'RECEIPT', input, async (db, now, items, lines) => {
        const delivered = arrivingUnits(items, lines).map((u) => ({ lineId: u.sourceLineId ?? '', quantity: formatQuantity(u.quantity.base) }));
        const rules = await db.erpPurchasingPolicy.findFirst({ where: { tenantId: ctx.tenantId }, select: { quantityToleranceBp: true } });
        const plan = planPurchaseReceipt({ status: now.order.status, lines: progressOf(now) }, delivered, rules?.quantityToleranceBp ?? 0);
        if ('refusal' in plan) refuseMove(plan.refusal, now.order);
        return receiptLinesInTx(db, ctx, { warehouseId: now.order.warehouseId, items, lines });
    });
}

/** Send goods back to the supplier, from where they are now. */
export async function returnErpPurchaseOrderToSupplier(
    ctx: RequestContext, orderId: string, input: OrderMoveInput<OrderLineMove>,
): Promise<ErpPurchaseMovementAnswer> {
    return moveOnOrder(ctx, orderId, 'SUPPLIER_RETURN', input, async (db, now, items, lines) => {
        const parts = (await namedPartsInTx(db, ctx, { warehouseId: now.order.warehouseId, items, lines })).flat();
        const plan = planSupplierReturn(progressOf(now), parts.map((p) => ({ lineId: p.sourceLineId ?? '', quantity: formatQuantity(p.quantity.base) })));
        if ('refusal' in plan) refuseMove(plan.refusal, now.order);
        await assertArrivedOnOrder(db, ctx, now.order.id, parts);
        return allocatedLines(parts, 'OUT');
    });
}

/** A lot or a serial number goes back on the order line it came in on. */
async function assertArrivedOnOrder(
    db: PrismaTx, ctx: RequestContext, orderId: string,
    parts: ReadonlyArray<{ sourceLineId: string | null; lotId: string | null; serialId: string | null }>,
): Promise<void> {
    const tracked = parts.filter((p) => p.lotId !== null || p.serialId !== null);
    if (tracked.length === 0) return;
    const arrived = await db.erpStockMovementLine.findMany({
        where: {
            tenantId: ctx.tenantId, kind: 'RECEIPT', sourceLineId: { in: [...new Set(tracked.flatMap((p) => p.sourceLineId ?? []))] },
            movement: { sourceKind: 'PURCHASE_ORDER', sourceId: orderId },
            OR: [{ lotId: { in: tracked.flatMap((p) => p.lotId ?? []) } }, { serialId: { in: tracked.flatMap((p) => p.serialId ?? []) } }],
        },
        select: { sourceLineId: true, lotId: true, serialId: true },
        distinct: ['sourceLineId', 'lotId', 'serialId'], take: RECEIVED_UNITS_MAX,
    });
    const key = (l: { sourceLineId: string | null; lotId: string | null; serialId: string | null }) => `${l.sourceLineId}:${l.lotId}:${l.serialId}`;
    const known = new Set(arrived.map(key));
    if (tracked.some((p) => !known.has(key(p)))) {
        throw new ConflictError('That lot or serial number did not come in on this order line.', { reason: 'ERP_PURCHASE_ORDER_NOT_ITS_GOODS' });
    }
}
