/**
 * P25.2a2 — RECEIVING AND SENDING BACK A PURCHASE ORDER (Inflect Business),
 * against the real database with row-level security live.
 *
 * What the part carries: a delivery is a stock movement of the order's own
 * warehouse and moves the order's lines with it; a line arrives in parts, over
 * several lots, by serial number and in any unit; nothing over the order (plus
 * the tolerance) gets in, however many deliveries arrive at once; a repeated
 * command answers with the first movement; what goes back is what this order
 * brought in; a mistaken delivery is undone by a second person and leaves the
 * order as it was; the database refuses what the usecases refuse.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import type { RequestContext } from '@/app-layer/types';
import { stockDayOf } from '@/lib/erp/stock';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import {
    approveErpPurchaseOrder, cancelErpPurchaseOrder, closeErpPurchaseOrder, createErpPurchaseOrder, getErpPurchaseOrder,
    submitErpPurchaseOrder, updateErpPurchaseOrder, type ErpPurchaseOrderView,
} from '@/app-layer/usecases/erp/purchase-orders';
import { receiveErpPurchaseOrder, returnErpPurchaseOrderToSupplier } from '@/app-layer/usecases/erp/purchase-receipts';
import { decideStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { dispatchErpStock, relocateErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { allocatedLines, readStockItemsInTx, receiptLinesInTx } from '@/app-layer/usecases/erp/stock-lines';
import { lockStockInTx, postStockMovementInTx, runStockTx } from '@/app-layer/usecases/erp/stock-journal';
import { reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';

let mockBrake = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return mockBrake;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpprc');
const { T1 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let supplierId = '';
let w: StockWarehouse;

interface AskedOrderLine { item: StockItemRecord; quantity: string; unitId?: string }
async function approved(lines: AskedOrderLine[], warehouseId = w.id): Promise<ErpPurchaseOrderView> {
    const { order } = await createErpPurchaseOrder(clerk, {
        supplierId, warehouseId, expectedDay: '2026-04-15', lines: lines.map((l) => ({ itemId: l.item.id, quantity: l.quantity, unitId: l.unitId, unitPrice: '2.50' })), commandId: stockCommand(),
    });
    const sent = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: world.user.owner });
    return approveErpPurchaseOrder(owner, order.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
}
type ReceiveLine = Parameters<typeof receiveErpPurchaseOrder>[2]['lines'][number];
const receive = (order: ErpPurchaseOrderView, lines: ReceiveLine[], commandId = stockCommand(), ctx = clerk) =>
    receiveErpPurchaseOrder(ctx, order.id, { lines, commandId });
const sendBack = (order: ErpPurchaseOrderView, lines: Omit<ReceiveLine, 'expiryDay'>[], commandId = stockCommand()) =>
    returnErpPurchaseOrderToSupplier(clerk, order.id, { lines, commandId });
const undo = async (movementId: string) => {
    const { correction } = await prepareStockReversal(owner, { movementId, commandId: stockCommand() });
    return decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
};
const progress = async (order: ErpPurchaseOrderView) => {
    const now = await getErpPurchaseOrder(clerk, order.id);
    return [now.status, ...now.lines.map((l) => `${l.receivedQuantity}-${l.returnedQuantity}`)];
};
const day = (n: number) => stockDayOf(new Date(Date.now() + n * 86_400_000));

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk] = await Promise.all((['owner', 'controller', 'clerk'] as const).map((p) => world.ctxOf(T1, p)));
    supplierId = (await createErpSupplier(owner, { legalName: 'Synthetic Supplies EOOD', countryCode: 'BG' })).id;
    w = await stock.erpWarehouse();
});

afterAll(async () => {
    await world.tearDown([
        ...stockTables(prisma).slice(0, 5),
        (q) => prisma.erpPurchaseOrder.deleteMany(q),
        (q) => prisma.erpPurchasingPolicy.deleteMany(q),
        ...stockTables(prisma).slice(5),
        (q) => prisma.task.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

afterEach(async () => {
    mockBrake = true;
    await prisma.erpPurchasingPolicy.deleteMany({ where: { tenantId: T1 } });
});

describe('receiving', () => {
    test('an order arrives in parts, and the order, the balance and the journal say the same', async () => {
        const [a, b] = [await stock.item(), await stock.item()];
        const order = await approved([{ item: a, quantity: '10' }, { item: b, quantity: '4' }]);
        const first = await receiveErpPurchaseOrder(clerk, order.id, {
            lines: [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '6' }, { orderLineId: order.lines[1].id, binId: w.b1, quantity: '4' }],
            documentRef: 'WB-17', commandId: stockCommand(),
        });
        expect(first).toMatchObject({
            replayed: false,
            movement: { kind: 'RECEIPT', warehouseId: w.id, sourceKind: 'PURCHASE_ORDER', sourceId: order.id, orderReference: order.orderLabel, documentRef: 'WB-17', createdByUserId: world.user.clerk },
            order: { status: 'PARTIALLY_RECEIVED', version: order.version + 2 },
        });
        expect(first.order.lines).toMatchObject([
            { receivedQuantity: '6', returnedQuantity: '0', remainingQuantity: '4' },
            { receivedQuantity: '4', returnedQuantity: '0', remainingQuantity: '0' },
        ]);
        expect(await stock.balance(w.id, a.id)).toBe('6/0');
        const second = await receive(order, [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '4' }]);
        expect(second.order.status).toBe('RECEIVED');
        // The order names its deliveries, newest first, with what each did.
        const read = await getErpPurchaseOrder(clerk, order.id);
        expect(read).toEqual(second.order);
        expect(read.moreReceipts).toBe(false);
        expect(read.receipts.map((r) => [r.id, r.kind, r.undoneByMovementId])).toEqual([[second.movement.id, 'RECEIPT', null], [first.movement.id, 'RECEIPT', null]]);
        expect(read.receipts[0].lines).toEqual([{ orderLineId: order.lines[0].id, quantity: '4' }]);
        // One cost event per line, waiting for its cost.
        expect(await prisma.erpCostEvent.count({ where: { tenantId: T1, itemId: { in: [a.id, b.id] }, kind: 'RECEIPT', state: 'PENDING' } })).toBe(3);
        const audited = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action: 'ERP_PURCHASE_ORDER_DELIVERY_RECEIVED', entityId: order.id }, orderBy: { createdAt: 'asc' } });
        expect(audited.detailsJson).toMatchObject({ movementId: first.movement.id, fromStatus: 'APPROVED', toStatus: 'PARTIALLY_RECEIVED', lineCount: 2 });
        expect(await reconcileWarehouse(owner, w.id)).toMatchObject({ differences: [] });
    });

    test('a line is split over lots, counted in boxes and by serial number', async () => {
        const [lots, boxed, serials] = [await stock.item('LOT', { expiry: true }), await stock.item(), await stock.item('SERIAL')];
        await prisma.erpItemUnitConversion.create({ data: { tenantId: T1, itemId: boxed.id, unitId: stock.boxId, numerator: 12, denominator: 1 } });
        const order = await approved([{ item: lots, quantity: '10' }, { item: boxed, quantity: '3', unitId: stock.boxId }, { item: serials, quantity: '2' }]);
        const [l1, l2, l3] = order.lines.map((l) => l.id);
        const { movement, order: after } = await receive(order, [
            { orderLineId: l1, binId: w.a1, quantity: '7', lotCode: 'l-1', expiryDay: day(30) },
            { orderLineId: l1, binId: w.b1, quantity: '3', lotCode: 'l-2', expiryDay: day(60) },
            { orderLineId: l2, binId: w.a1, quantity: '2', unitId: stock.boxId },
            { orderLineId: l3, binId: w.a1, serialCodes: ['sn-1', 'sn-2'] },
        ]);
        expect(after.status).toBe('PARTIALLY_RECEIVED');
        expect(after.lines.map((l) => l.receivedQuantity)).toEqual(['10', '24', '2']);
        expect(movement.lines).toHaveLength(5);
        // The rest comes loose.
        expect((await receive(order, [{ orderLineId: l2, binId: w.a1, quantity: '12' }])).order.status).toBe('RECEIVED');
        // What an item's rule asks for is asked of a delivery too.
        const more = await approved([{ item: lots, quantity: '1' }, { item: serials, quantity: '1' }]);
        expect(await reasonOf(receive(more, [{ orderLineId: more.lines[0].id, binId: w.a1, quantity: '1' }]))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(receive(more, [{ orderLineId: more.lines[1].id, binId: w.a1, serialCodes: ['SN-1'] }]))).not.toBe('resolved');
    });

    test('more than was ordered is refused with what is still to come, and the tolerance is the most it gives', async () => {
        const item = await stock.item('LOT');
        const order = await approved([{ item, quantity: '100' }]);
        const line = order.lines[0].id;
        const at = (quantity: string, lotCode = 'A') => ({ orderLineId: line, binId: w.a1, quantity, lotCode });
        await receive(order, [at('40')]);
        await expect(receive(order, [at('60'), at('1', 'B')])).rejects.toMatchObject({
            details: { reason: 'ERP_PURCHASE_ORDER_OVER_RECEIPT', lineNo: 1, remaining: '60', most: '60' },
        });
        expect(await progress(order)).toEqual(['PARTIALLY_RECEIVED', '40-0']);
        await prisma.erpPurchasingPolicy.create({ data: { tenantId: T1, quantityToleranceBp: 500 } });
        expect(await reasonOf(receive(order, [at('66')]))).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
        // The first lot completes the order; the second is still the same delivery.
        expect((await receive(order, [at('60'), at('5', 'B')])).order).toMatchObject({ status: 'RECEIVED', lines: [{ receivedQuantity: '105', remainingQuantity: '0' }] });
        expect(await reasonOf(receive(order, [at('1')]))).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
    });

    test('a repeated command answers with the first movement, and never means something else', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '5' }]);
        const commandId = stockCommand();
        const ask = [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '5' }];
        const first = await receive(order, ask, commandId);
        // The order is complete by now: a replay is answered before that is asked.
        const again = await receive(order, ask, commandId);
        expect(again).toEqual({ ...first, replayed: true });
        expect(await reasonOf(receive(order, [{ ...ask[0], quantity: '4' }], commandId))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect(await reasonOf(sendBack(order, ask, commandId))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect(await stock.balance(w.id, item.id)).toBe('5/0');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'ERP_PURCHASE_ORDER_DELIVERY_RECEIVED', entityId: order.id } })).toBe(1);
    });

    test('ten deliveries at once keep to the order, and one command sent ten times is one delivery', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '7' }]);
        const line = { orderLineId: order.lines[0].id, binId: w.a1, quantity: '2' };
        const reasons = await Promise.all(Array.from({ length: 10 }, () => reasonOf(receive(order, [line]))));
        expect(reasons.filter((r) => r === 'resolved')).toHaveLength(3);
        expect(new Set(reasons)).toEqual(new Set(['resolved', 'ERP_PURCHASE_ORDER_OVER_RECEIPT']));
        const commandId = stockCommand();
        const answers = await Promise.all(Array.from({ length: 10 }, () => receive(order, [{ ...line, quantity: '1' }], commandId)));
        expect(answers.filter((a) => !a.replayed)).toHaveLength(1);
        expect(new Set(answers.map((a) => a.movement.id)).size).toBe(1);
        expect(await progress(order)).toEqual(['RECEIVED', '7-0']);
        expect(await stock.balance(w.id, item.id)).toBe('7/0');
        expect(await reconcileWarehouse(owner, w.id)).toMatchObject({ differences: [] });
    });

    test('two items of one order arriving, going back and being undone at once do not block one another', async () => {
        const items = await Promise.all([stock.item(), stock.item()]);
        const order = await approved(items.map((item) => ({ item, quantity: '20' })));
        const line = (n: number, quantity: string) => [{ orderLineId: order.lines[n].id, binId: w.a1, quantity }];
        const wrong = await receive(order, line(0, '3'));
        await receive(order, line(1, '5'));
        const { correction } = await prepareStockReversal(owner, { movementId: wrong.movement.id, commandId: stockCommand() });
        await Promise.all([
            decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash }),
            receive(order, line(1, '4')), receive(order, line(0, '6')), sendBack(order, line(1, '2')), receive(order, line(1, '1')),
        ]);
        expect(await progress(order)).toEqual(['PARTIALLY_RECEIVED', '6-0', '10-2']);
    });

    test('nothing arrives where it should not', async () => {
        const item = await stock.item();
        const other = await stock.erpWarehouse();
        const external = await stock.externalWarehouse();
        const order = await approved([{ item, quantity: '5' }]);
        const line = order.lines[0].id;
        // The order is for one warehouse: another's bin is not a place of it.
        await expect(receive(order, [{ orderLineId: line, binId: other.a1, quantity: '1' }])).rejects.toMatchObject({ status: 404 });
        const second = await approved([{ item, quantity: '5' }]);
        expect(await reasonOf(receive(order, [{ orderLineId: second.lines[0].id, binId: w.a1, quantity: '1' }]))).toBe('ERP_PURCHASE_ORDER_LINE_UNKNOWN');
        const abroad = await approved([{ item, quantity: '5' }], external.id);
        expect(await reasonOf(receive(abroad, [{ orderLineId: abroad.lines[0].id, binId: external.a1, quantity: '1' }]))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        const cold = await approved([{ item, quantity: '5' }], other.id);
        await prisma.erpWarehouse.update({
            where: { id: other.id }, data: { status: 'FROZEN', frozenAt: new Date(), frozenByUserId: world.user.owner, freezeCode: 'STOCK_COUNT', version: { increment: 1 } },
        });
        expect(await reasonOf(receive(cold, [{ orderLineId: cold.lines[0].id, binId: other.a1, quantity: '1' }]))).toBe('ERP_WAREHOUSE_FROZEN');
        mockBrake = false;
        expect(await reasonOf(receive(order, [{ orderLineId: line, binId: w.a1, quantity: '1' }]))).toBe('ERP_STOCK_WRITES_PAUSED');
        mockBrake = true;
        expect(await progress(order)).toEqual(['APPROVED', '0-0']);
    });

    test('an order nobody approved, a cancelled and a closed one take nothing', async () => {
        const item = await stock.item();
        const { order: draft } = await createErpPurchaseOrder(clerk, { supplierId, warehouseId: w.id, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity: '3', unitPrice: '1' }], commandId: stockCommand() });
        const one = [{ orderLineId: draft.lines[0].id, binId: w.a1, quantity: '1' }];
        await expect(receive(draft, one)).rejects.toMatchObject({ details: { reason: 'ERP_PURCHASE_ORDER_NOT_OPEN', status: 'DRAFT' } });
        await cancelErpPurchaseOrder(clerk, draft.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' });
        expect(await reasonOf(receive(draft, one))).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
        const order = await approved([{ item, quantity: '3' }]);
        const line = { orderLineId: order.lines[0].id, binId: w.a1, quantity: '2' };
        const { order: part, movement } = await receive(order, [line]);
        await closeErpPurchaseOrder(clerk, order.id, { expectedVersion: part.version, closeCode: 'SUPPLIER_SHORT' });
        expect(await reasonOf(receive(order, [{ ...line, quantity: '1' }]))).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
        // A closed order still sends goods back, is still corrected, and stays closed.
        expect((await sendBack(order, [{ ...line, quantity: '1' }])).order.status).toBe('CLOSED');
        expect(await reasonOf(undo(movement.id))).toBe('ERP_PURCHASE_ORDER_RETURNED');
        expect(await progress(order)).toEqual(['CLOSED', '2-1']);
    });
});

describe('sending back', () => {
    test('what goes back reopens the shortage, and a replacement may come', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '10' }]);
        const line = { orderLineId: order.lines[0].id, binId: w.a1, quantity: '10' };
        await receive(order, [line]);
        const back = await sendBack(order, [{ ...line, quantity: '3' }]);
        expect(back).toMatchObject({ movement: { kind: 'SUPPLIER_RETURN', orderReference: order.orderLabel }, order: { status: 'PARTIALLY_RECEIVED', lines: [{ receivedQuantity: '10', returnedQuantity: '3', remainingQuantity: '3' }] } });
        expect(back.order.receipts[0]).toMatchObject({ kind: 'SUPPLIER_RETURN', lines: [{ orderLineId: line.orderLineId, quantity: '3' }] });
        expect(await stock.balance(w.id, item.id)).toBe('7/0');
        expect(await reasonOf(sendBack(order, [{ ...line, quantity: '8' }]))).toBe('ERP_STOCK_INSUFFICIENT');
        expect((await receive(order, [{ ...line, quantity: '3' }])).order.status).toBe('RECEIVED');
        // Undoing the return would keep thirteen of the ten that were ordered.
        expect(await reasonOf(undo(back.movement.id))).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
        expect(await progress(order)).toEqual(['RECEIVED', '13-3']);
        const audited = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action: 'ERP_PURCHASE_ORDER_SENT_BACK', entityId: order.id } });
        expect(audited.detailsJson).toMatchObject({ movementId: back.movement.id, fromStatus: 'RECEIVED', toStatus: 'PARTIALLY_RECEIVED' });
    });

    test('never more than this order brought in and still keeps, whatever else is in the bin', async () => {
        const item = await stock.item();
        const [one, two] = [await approved([{ item, quantity: '4' }]), await approved([{ item, quantity: '9' }])];
        await receive(one, [{ orderLineId: one.lines[0].id, binId: w.a1, quantity: '4' }]);
        await receive(two, [{ orderLineId: two.lines[0].id, binId: w.a1, quantity: '9' }]);
        await expect(sendBack(one, [{ orderLineId: one.lines[0].id, binId: w.a1, quantity: '5' }])).rejects.toMatchObject({
            details: { reason: 'ERP_PURCHASE_ORDER_OVER_RETURN', lineNo: 1, most: '4' },
        });
        const reasons = await Promise.all(Array.from({ length: 10 }, () => reasonOf(sendBack(one, [{ orderLineId: one.lines[0].id, binId: w.a1, quantity: '1' }]))));
        expect(reasons.filter((r) => r === 'resolved')).toHaveLength(4);
        expect(await progress(one)).toEqual(['PARTIALLY_RECEIVED', '4-4']);
        expect(await progress(two)).toEqual(['RECEIVED', '9-0']);
        expect(await stock.balance(w.id, item.id)).toBe('9/0');
    });

    test('a lot and a serial number go back on the line they came in on, from quarantine and past their day too', async () => {
        const [lots, serials] = [await stock.item('LOT', { expiry: true }), await stock.item('SERIAL')];
        const [one, two] = [await approved([{ item: lots, quantity: '5' }, { item: serials, quantity: '2' }]), await approved([{ item: lots, quantity: '5' }, { item: serials, quantity: '1' }])];
        await receive(one, [
            { orderLineId: one.lines[0].id, binId: w.quarantine, quantity: '5', lotCode: 'OLD', expiryDay: day(-1) },
            { orderLineId: one.lines[1].id, binId: w.a1, serialCodes: ['R-1', 'R-2'] },
        ]);
        await receive(two, [
            { orderLineId: two.lines[0].id, binId: w.a1, quantity: '5', lotCode: 'NEW', expiryDay: day(9) },
            { orderLineId: two.lines[1].id, binId: w.a1, serialCodes: ['R-3'] },
        ]);
        expect(await reasonOf(sendBack(one, [{ orderLineId: one.lines[0].id, binId: w.a1, quantity: '1', lotCode: 'NEW' }]))).toBe('ERP_PURCHASE_ORDER_NOT_ITS_GOODS');
        expect(await reasonOf(sendBack(one, [{ orderLineId: one.lines[1].id, binId: w.a1, serialCodes: ['R-3'] }]))).toBe('ERP_PURCHASE_ORDER_NOT_ITS_GOODS');
        const back = await sendBack(one, [
            { orderLineId: one.lines[0].id, binId: w.quarantine, quantity: '5', lotCode: 'old' },
            { orderLineId: one.lines[1].id, binId: w.a1, serialCodes: ['r-2'] },
        ]);
        expect(back.order.lines.map((l) => l.returnedQuantity)).toEqual(['5', '1']);
        // The one that left is not there to be sent twice.
        expect(await reasonOf(sendBack(one, [{ orderLineId: one.lines[1].id, binId: w.a1, serialCodes: ['R-2'] }]))).not.toBe('resolved');
        // Undone, it is back in its bin and on the order.
        await undo(back.movement.id);
        expect(await progress(one)).toEqual(['RECEIVED', '5-0', '2-0']);
        expect(await reconcileWarehouse(owner, w.id)).toMatchObject({ differences: [] });
    });
});

describe('undoing a delivery', () => {
    test('a second person’s approval takes it off the order, once', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '10' }]);
        const line = { orderLineId: order.lines[0].id, binId: w.a1, quantity: '10' };
        const { movement } = await receive(order, [line]);
        const { correction } = await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() });
        // Prepared is not undone, and whoever prepared it does not approve it.
        expect(await progress(order)).toEqual(['RECEIVED', '10-0']);
        await expect(decideStockCorrection(owner, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash })).rejects.toMatchObject({ status: 403 });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        const now = await getErpPurchaseOrder(clerk, order.id);
        expect(now).toMatchObject({ status: 'APPROVED', lines: [{ receivedQuantity: '0', remainingQuantity: '10' }], receipts: [{ id: movement.id, undoneByMovementId: expect.any(String) }] });
        expect(await stock.balance(w.id, item.id)).toBe('0/0');
        expect(await reasonOf(prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() }))).toBe('ERP_STOCK_ALREADY_REVERSED');
        // The delivery is recorded again, rightly.
        expect((await receive(order, [{ ...line, quantity: '9' }])).order.status).toBe('PARTIALLY_RECEIVED');
    });

    test('not after the goods went on, or back to the supplier', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '10' }]);
        const line = { orderLineId: order.lines[0].id, binId: w.a1, quantity: '5' };
        const first = await receive(order, [line]);
        await dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        expect(await reasonOf(undo(first.movement.id))).toBe('ERP_STOCK_INSUFFICIENT');
        const second = await receive(order, [line]);
        await sendBack(order, [{ ...line, quantity: '6' }]);
        expect(await reasonOf(undo(second.movement.id))).toBe('ERP_PURCHASE_ORDER_RETURNED');
        // Enough on hand from elsewhere does not change what this order keeps.
        const third = await approved([{ item, quantity: '20' }]);
        await receive(third, [{ orderLineId: third.lines[0].id, binId: w.a1, quantity: '20' }]);
        expect(await reasonOf(undo(second.movement.id))).toBe('ERP_PURCHASE_ORDER_RETURNED');
        await relocateErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId: w.a1, toBinId: w.b1, quantity: '1' }], commandId: stockCommand() });
        expect(await progress(order)).toEqual(['PARTIALLY_RECEIVED', '10-6']);
    });
});

describe('who may, and whose', () => {
    test('the warehouse key moves goods; readers, other workspaces and one without ERP do not', async () => {
        const item = await stock.item();
        const order = await approved([{ item, quantity: '5' }]);
        const line = [{ orderLineId: order.lines[0].id, binId: w.a1, quantity: '1' }];
        for (const person of ['reader', 'auditor'] as const) {
            const ctx = await world.ctxOf(T1, person);
            await expect(receive(order, line, stockCommand(), ctx)).rejects.toMatchObject({ status: 403 });
            await expect(returnErpPurchaseOrderToSupplier(ctx, order.id, { lines: line, commandId: stockCommand() })).rejects.toMatchObject({ status: 403 });
            expect((await getErpPurchaseOrder(ctx, order.id)).receipts).toEqual([]);
        }
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', userId: world.user.reader } })).toBe(2);
        for (const [tenantId, person] of [[world.T2, 'owner2'], [world.T3, 'owner3']] as const) {
            const ctx = await world.ctxOf(tenantId, person);
            await expect(receive(order, line, stockCommand(), ctx)).rejects.toMatchObject({ status: 404 });
            await expect(returnErpPurchaseOrderToSupplier(ctx, order.id, { lines: line, commandId: stockCommand() })).rejects.toMatchObject({ status: 404 });
        }
        expect(await progress(order)).toEqual(['APPROVED', '0-0']);
    });
});

describe('what the database refuses whoever writes', () => {
    /** The one stock writer, handed what the purchase usecases never would. */
    const post = (over: { sourceId: string; sourceLineId: string | null; itemId: string; quantity: string; warehouse?: StockWarehouse }) => runStockTx(clerk, async (db) => {
        const at = over.warehouse ?? w;
        await lockStockInTx(db, clerk, { warehouseIds: [at.id], itemIds: [over.itemId] });
        const items = await readStockItemsInTx(db, clerk, [over.itemId]);
        const lines = await receiptLinesInTx(db, clerk, { warehouseId: at.id, items, lines: [{ itemId: over.itemId, binId: at.a1, quantity: over.quantity, sourceLineId: over.sourceLineId }] });
        const command = stockCommand();
        return postStockMovementInTx(db, clerk, {
            kind: 'RECEIPT', warehouseId: at.id, occurredAt: new Date(), sourceKind: 'PURCHASE_ORDER', sourceId: over.sourceId, commandId: command, commandHash: 'a'.repeat(64), lines,
        });
    });

    test('a movement that is not the order’s, too much of it, and a quantity nobody received', async () => {
        const [item, stranger] = [await stock.item(), await stock.item()];
        const other = await stock.erpWarehouse();
        const [order, elsewhere] = [await approved([{ item, quantity: '5' }]), await approved([{ item, quantity: '5' }])];
        const ask = { sourceId: order.id, sourceLineId: order.lines[0].id, itemId: item.id, quantity: '1' };
        await expect(post({ ...ask, itemId: stranger.id })).rejects.toThrow('The stock journal refused this movement.');
        await expect(post({ ...ask, sourceLineId: null })).rejects.toThrow('The stock journal refused this movement.');
        await expect(post({ ...ask, sourceLineId: elsewhere.lines[0].id })).rejects.toThrow('The stock journal refused this movement.');
        await expect(post({ ...ask, sourceId: 'no-such-order' })).rejects.toThrow('The stock journal refused this movement.');
        await expect(post({ ...ask, warehouse: other })).rejects.toThrow('The stock journal refused this movement.');
        expect(await reasonOf(post({ ...ask, quantity: '6' }))).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
        await post({ ...ask, quantity: '5' });
        expect(await reasonOf(post(ask))).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
        await expect(prisma.erpPurchaseOrderLine.update({ where: { id: order.lines[0].id }, data: { receivedQuantity: '1' } })).rejects.toThrow('ERP_PURCHASE_ORDER_LINE_FIXED');
        expect(allocatedLines([], 'OUT')).toEqual([]);
    });

    test('a line of an earlier revision of the order takes nothing in', async () => {
        const item = await stock.item();
        const asked = (quantity: string) => ({ supplierId, warehouseId: w.id, expectedDay: '2026-04-15', lines: [{ itemId: item.id, quantity, unitPrice: '2.50' }] });
        const { order: draft } = await createErpPurchaseOrder(clerk, { ...asked('50'), commandId: stockCommand() });
        const edited = await updateErpPurchaseOrder(clerk, draft.id, { ...asked('5'), expectedVersion: draft.version });
        const sent = await submitErpPurchaseOrder(clerk, draft.id, { expectedVersion: edited.version, approverUserId: world.user.owner });
        const order = await approveErpPurchaseOrder(owner, draft.id, { expectedVersion: sent.version, expectedContentHash: sent.contentHash! });
        expect(order.lines[0].id).not.toBe(draft.lines[0].id);
        await expect(post({ sourceId: order.id, sourceLineId: draft.lines[0].id, itemId: item.id, quantity: '1' })).rejects.toThrow('The stock journal refused this movement.');
        await post({ sourceId: order.id, sourceLineId: order.lines[0].id, itemId: item.id, quantity: '1' });
        expect(await progress(order)).toEqual(['PARTIALLY_RECEIVED', '1-0']);
    });
});
