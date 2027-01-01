/**
 * P25.3a — ERP'S OWN SALES ORDERS (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: a workspace with ERP and no CRM takes an order from
 * reservation to delivery; ten units with four reserved and those four sent
 * leave six on hand and six available, and saying any of it again changes
 * nothing; of two or ten dispatches after the last unit one succeeds;
 * nothing goes out beyond what was ordered or held; a customer's return and
 * an undelivered parcel are two different things; an invoice request moves no
 * stock; and a month counts what was delivered in it, by the day it was
 * delivered.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { fieldNamesOf } from '../helpers/field-names';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { dayAsDate, periodBounds } from '@/lib/erp/books';
import { stockDayOf } from '@/lib/erp/stock';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { createErpOutlet, getErpOutlet, listErpOutlets, updateErpOutlet } from '@/app-layer/usecases/erp/outlets';
import {
    cancelErpSalesOrder, confirmErpSalesOrder, createErpSalesOrder, getErpSalesOrder, listErpSalesOrders,
    type ErpSalesOrderInput, type ErpSalesOrderView,
} from '@/app-layer/usecases/erp/sales-orders';
import {
    dispatchErpSalesOrder, releaseErpSalesOrder, reserveErpSalesOrder, returnErpSalesOrder, returnUndeliveredErpSalesOrder,
} from '@/app-layer/usecases/erp/sales-order-stock';
import { readErpDeliveryAttribution, recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { decideStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { dispatchErpStock, receiveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { getErpStockAvailability } from '@/app-layer/usecases/erp/stock-reads';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

let mockBrake = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return mockBrake;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpso', { explicitT1: true });
const { T1, T2, T3 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let auditor: RequestContext;
let customerId = '';

const today = stockDayOf(new Date());

type Lines = ErpSalesOrderInput['lines'];
const input = (w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}) =>
    ({ customerId, warehouseId: w.id, orderedDay: today, lines, commandId: stockCommand(), ...over });
async function confirmed(w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}): Promise<ErpSalesOrderView> {
    const { order } = await createErpSalesOrder(clerk, input(w, lines, over));
    return confirmErpSalesOrder(clerk, order.id, { expectedVersion: order.version });
}
/** An order for one item, everything of it held and sent. */
async function sent(w: StockWarehouse, item: StockItemRecord, quantity: string, over: Partial<ErpSalesOrderInput> = {}, occurredAt?: string) {
    const order = await confirmed(w, [{ itemId: item.id, quantity }], over);
    await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
    return dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand(), occurredAt });
}
const outcome = (orderId: string, movementId: string, kind: 'DELIVERED' | 'UNDELIVERED', outcomeDay?: string) =>
    recordErpDeliveryOutcome(clerk, orderId, { movementId, outcome: kind, outcomeDay, commandId: stockCommand() });
const figures = (order: ErpSalesOrderView, i = 0) => {
    const l = order.lines[i];
    return { sent: l.dispatchedQuantity, delivered: l.deliveredQuantity, returned: l.returnedQuantity, undelivered: l.undeliveredQuantity, held: l.reservedQuantity, left: l.outstandingQuantity };
};
/** Undo a movement the way the product does: one person prepares, another approves. */
async function reverse(movementId: string): Promise<string> {
    return reasonOf((async () => {
        const { correction } = await prepareStockReversal(owner, { movementId, commandId: stockCommand() });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
    })());
}

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk, reader, auditor] = await Promise.all((['owner', 'controller', 'clerk', 'reader', 'auditor'] as const).map((p) => world.ctxOf(T1, p)));
    customerId = (await createErpCustomer(owner, { legalName: 'Synthetic Buyer EOOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await world.tearDown([
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        ...stockTables(prisma),
        (q) => prisma.erpCustomer.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

afterEach(() => {
    mockBrake = true;
});

describe('from an order to a delivery, with no CRM', () => {
    it('ten units, four reserved and sent: six on hand, six available, and nothing said twice counts twice', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const create = input(w, [{ itemId: item.id, quantity: '4' }], { customerOrderRef: ' Web  1001 ' });
        const { order } = await createErpSalesOrder(clerk, create);
        expect(order).toMatchObject({ status: 'DRAFT', version: 1, customerOrderRef: 'Web 1001', currency: 'EUR', netMinor: 4000, vatMinor: 800, grossMinor: 4800 });
        await confirmErpSalesOrder(clerk, order.id, { expectedVersion: 1 });

        const reserve = { commandId: stockCommand() };
        const held = await reserveErpSalesOrder(clerk, order.id, reserve);
        expect(held.movement).toMatchObject({ kind: 'RESERVATION', sourceKind: 'SALES_ORDER', sourceId: order.id, orderReference: 'Web 1001' });
        expect(figures(held.order)).toEqual({ sent: '0', delivered: '0', returned: '0', undelivered: '0', held: '4', left: '4' });
        expect(await stock.balance(w.id, item.id)).toBe('10/4');

        const dispatch = { commandId: stockCommand(), documentRef: 'WB-1' };
        const out = await dispatchErpSalesOrder(clerk, order.id, dispatch);
        expect(out.order.status).toBe('DISPATCHED');
        expect(await stock.balance(w.id, item.id)).toBe('6/0');
        expect(await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).toMatchObject({ warehouses: [{ figures: { onHand: '6', reserved: '0', available: '6' } }] });
        const deliver = { movementId: out.movement.id, outcome: 'DELIVERED' as const, commandId: stockCommand() };
        await recordErpDeliveryOutcome(clerk, order.id, deliver);

        const settled = await getErpSalesOrder(clerk, order.id);
        // Every command again, late and out of order: each answers what it did.
        for (const again of [
            () => recordErpDeliveryOutcome(clerk, order.id, deliver), () => dispatchErpSalesOrder(clerk, order.id, dispatch),
            () => reserveErpSalesOrder(clerk, order.id, reserve), () => createErpSalesOrder(clerk, create),
        ]) expect(await again()).toMatchObject({ replayed: true });
        expect(await getErpSalesOrder(clerk, order.id)).toEqual(settled);
        expect(await stock.balance(w.id, item.id)).toBe('6/0');
        expect(settled.movements.items.map((m) => [m.kind, m.outcome?.outcome ?? null])).toEqual([['DISPATCH', 'DELIVERED'], ['RESERVATION', null]]);

        // The same id with something else in it is a mistake, not a repeat.
        expect(await reasonOf(createErpSalesOrder(clerk, { ...create, customerOrderRef: 'Other' }))).toBe('ERP_SALES_ORDER_COMMAND_REUSED');
        expect(await reasonOf(dispatchErpSalesOrder(clerk, order.id, { ...dispatch, documentRef: 'WB-2' }))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect(await reasonOf(recordErpDeliveryOutcome(clerk, order.id, { ...deliver, outcome: 'UNDELIVERED' }))).toBe('ERP_DELIVERY_OUTCOME_COMMAND_REUSED');
        expect(await reasonOf(outcome(order.id, out.movement.id, 'DELIVERED'))).toBe('ERP_DELIVERY_OUTCOME_RECORDED');
    });

    it('is priced from the list, in the ordered unit, and refuses a line it cannot price', async () => {
        const item = await stock.item();
        await prisma.erpItemUnitConversion.create({ data: { tenantId: T1, itemId: item.id, unitId: stock.boxId, numerator: 12, denominator: 1 } });
        const w = await stock.erpWarehouse();
        const { order } = await createErpSalesOrder(clerk, input(w, [
            { itemId: item.id, quantity: '2' },
            { itemId: item.id, quantity: '2', unitId: stock.boxId, unitPrice: '99.995', vatRateBp: 900 },
        ]));
        expect(order.lines.map((l) => [l.unitPrice, l.baseQuantity, l.netMinor, l.vatRateBp])).toEqual([['10', '2', 2000, 2000], ['99.995', '24', 19999, 900]]);
        const refused = (line: Partial<Lines[number]>) => reasonOf(createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '1', ...line }])));
        expect(await refused({ unitId: stock.boxId })).toBe('ERP_SALES_LINE_PRICE_REQUIRED');
        expect(await refused({ quantity: '0' })).toBe('ERP_SALES_LINE_QUANTITY_INVALID');
        expect(await refused({ quantity: '1.5' })).toBe('ERP_SALES_LINE_QUANTITY_TOO_FINE');
        expect(await refused({ unitPrice: '-1' })).toBe('ERP_SALES_LINE_PRICE_INVALID');
        expect(await refused({ itemId: 'nowhere' })).toBe('ERP_SALES_LINE_ITEM_INVALID');
        expect(await reasonOf(createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '1' }], { customerId: 'nobody' })))).toBe('ERP_FIELD_INVALID');
        // Ten people drafting at once take ten numbers.
        const made = await Promise.all(Array.from({ length: 10 }, () => createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '1' }]))));
        expect(new Set(made.map((m) => m.order.orderNumber)).size).toBe(10);
    });

    it('is confirmed once and cancelled only while nothing is held or out', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const { order } = await createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '2' }]));
        expect(await reasonOf(reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOT_OPEN');
        const race = await Promise.all([1, 2].map(() => reasonOf(confirmErpSalesOrder(clerk, order.id, { expectedVersion: 1 }))));
        expect(race.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
        const held = await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const cancel = (expectedVersion: number) => cancelErpSalesOrder(clerk, order.id, { expectedVersion, cancelCode: 'CUSTOMER_CANCELLED' });
        expect(await reasonOf(cancel(1))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(cancel(held.order.version))).toBe('ERP_SALES_ORDER_RESERVED');
        const free = await releaseErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        expect(await reasonOf(releaseErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOTHING_RESERVED');
        expect(await stock.balance(w.id, item.id)).toBe('5/0');
        expect(await cancel(free.order.version)).toMatchObject({ status: 'CANCELLED', cancelCode: 'CUSTOMER_CANCELLED' });
        expect(await reasonOf(reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOT_OPEN');
        const { order: out } = await sent(w, item, '1');
        expect(await reasonOf(cancelErpSalesOrder(clerk, out.id, { expectedVersion: out.version, cancelCode: 'DUPLICATE' }))).toBe('ERP_SALES_ORDER_STATE');
    });
});

describe('holding and sending', () => {
    it('holds what is free where there is less than ordered, and says what is missing', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '3' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '5' }]);
        const command = { commandId: stockCommand() };
        const held = await reserveErpSalesOrder(clerk, order.id, command);
        expect(held.order.lines[0]).toMatchObject({ reservedQuantity: '3', unreservedQuantity: '2', outstandingQuantity: '5' });
        expect((await reserveErpSalesOrder(clerk, order.id, command)).order.lines[0]).toMatchObject({ reservedQuantity: '3', unreservedQuantity: '2' });
        expect(await reasonOf(reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_STOCK_INSUFFICIENT');
        expect((await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() })).order.status).toBe('PARTIALLY_DISPATCHED');
        await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '9' }], commandId: stockCommand() });
        const ask = (quantity: string) => reserveErpSalesOrder(clerk, order.id, { lines: [{ lineId: order.lines[0].id, quantity }], commandId: stockCommand() });
        expect(await reasonOf(ask('3'))).toBe('ERP_SALES_ORDER_OVER_RESERVED');
        await ask('1');
        expect(figures((await ask('1')).order)).toMatchObject({ sent: '3', held: '2', left: '2' });
        expect(await reasonOf(reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOTHING_TO_RESERVE');
        const last = await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        expect([last.order.status, last.movement.lines.length]).toEqual(['DISPATCHED', 2]);
        expect(await stock.balance(w.id, item.id)).toBe('7/0');
    });

    it('takes the soonest expiry first over several lots, in one delivery or two', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const w = await stock.erpWarehouse((x) => [
            { itemId: item.id, binId: x.a1, quantity: '4', lotCode: 'LATE', expiryDay: '2099-12-31' },
            { itemId: item.id, binId: x.b1, quantity: '3', lotCode: 'SOON', expiryDay: '2099-01-31' },
        ]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '5' }]);
        const held = await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        expect(held.movement.lines.map((l) => [l.lotCode, l.reservedDelta])).toEqual([['SOON', '3'], ['LATE', '2']]);
        const lineId = order.lines[0].id;
        const first = await dispatchErpSalesOrder(clerk, order.id, { lines: [{ lineId, quantity: '4' }], commandId: stockCommand() });
        expect(first.movement.lines.map((l) => [l.lotCode, l.onHandDelta])).toEqual([['SOON', '-3'], ['LATE', '-1']]);
        expect(await reasonOf(dispatchErpSalesOrder(clerk, order.id, { lines: [{ lineId, quantity: '2' }], commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOT_RESERVED');
        expect((await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() })).order.status).toBe('DISPATCHED');
        expect(await stock.balance(w.id, item.id)).toBe('2/0');

        // A lot comes back only as the lot that went out, and only as much of it.
        await outcome(order.id, first.movement.id, 'DELIVERED');
        const back = (lotCode: string, quantity: string) => returnErpSalesOrder(clerk, order.id, { lines: [{ lineId, binId: w.quarantine, lotCode, quantity }], commandId: stockCommand() });
        expect(await reasonOf(back('NEVER', '1'))).toBe('ERP_SALES_ORDER_OVER_RETURN');
        expect(await reasonOf(back('LATE', '3'))).toBe('ERP_SALES_ORDER_OVER_RETURN');
        expect(figures((await back('soon', '3')).order)).toMatchObject({ delivered: '4', returned: '3' });
        expect(await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).toMatchObject({ warehouses: [{ figures: { onHand: '5', quarantined: '3', available: '2' } }] });
    });

    it('sends the units named, each once', async () => {
        const item = await stock.item('SERIAL');
        const w = await stock.erpWarehouse((x) => ['S1', 'S2', 'S3'].map((serialCode) => ({ itemId: item.id, binId: x.a1, serialCode })));
        const order = await confirmed(w, [{ itemId: item.id, quantity: '2' }]);
        const lineId = order.lines[0].id;
        const held = await reserveErpSalesOrder(clerk, order.id, { lines: [{ lineId, serialCodes: ['S2', 'S3'] }], commandId: stockCommand() });
        const [s2, s3] = ['S2', 'S3'].map((code) => held.movement.lines.find((l) => l.serialCode === code)?.reservationId ?? '');
        const one = await dispatchErpSalesOrder(clerk, order.id, { reservations: [{ reservationId: s3 }], commandId: stockCommand() });
        expect(one.movement.lines.map((l) => l.serialCode)).toEqual(['S3']);
        expect(await reasonOf(dispatchErpSalesOrder(clerk, order.id, { reservations: [{ reservationId: s3 }], commandId: stockCommand() }))).toBe('ERP_STOCK_RESERVATION_SPENT');
        const undelivered = (code: string) => returnUndeliveredErpSalesOrder(clerk, order.id, { lines: [{ lineId, binId: w.a1, serialCodes: [code] }], commandId: stockCommand() });
        expect(await reasonOf(undelivered('S1'))).toBe('ERP_SALES_ORDER_OVER_RETURN');
        expect(await reasonOf(undelivered('S9'))).toBe('ERP_SALES_ORDER_OVER_RETURN');
        expect(figures((await undelivered('S3')).order)).toMatchObject({ sent: '1', undelivered: '1', left: '2', held: '1' });
        expect(await reasonOf(dispatchErpSalesOrder(clerk, order.id, { reservations: [{ reservationId: s2 }], lines: [{ lineId }], commandId: stockCommand() }))).toBe('ERP_FIELD_INVALID');
    });

    it('sends only its own reservations', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '4' }]);
        const [mine, other] = [await confirmed(w, [{ itemId: item.id, quantity: '2' }]), await confirmed(w, [{ itemId: item.id, quantity: '2' }])];
        const held = await reserveErpSalesOrder(clerk, other.id, { commandId: stockCommand() });
        const reservations = [{ reservationId: held.movement.lines[0].reservationId ?? '' }];
        expect(await reasonOf(dispatchErpSalesOrder(clerk, mine.id, { reservations, commandId: stockCommand() }))).toBe('status-404');
        expect(await reasonOf(releaseErpSalesOrder(clerk, mine.id, { reservations, commandId: stockCommand() }))).toBe('status-404');
        expect(await reasonOf(dispatchErpSalesOrder(clerk, mine.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOTHING_RESERVED');
        expect(await stock.balance(w.id, item.id)).toBe('4/2');
    });

    it.each([2, 10])('of %i dispatches after the last unit exactly one succeeds', async (n) => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '1' }]);
        // One order, its one reservation: everybody clicks at once.
        const order = await confirmed(w, [{ itemId: item.id, quantity: '1' }]);
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const answers = await Promise.all(Array.from({ length: n }, () => reasonOf(dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))));
        expect(answers.filter((a) => a === 'resolved')).toHaveLength(1);
        expect(new Set(answers.filter((a) => a !== 'resolved'))).toEqual(new Set(['ERP_SALES_ORDER_NOTHING_RESERVED']));
        expect(await stock.balance(w.id, item.id)).toBe('0/0');
    });

    it.each([2, 10])('of %i orders after the last unit exactly one holds and sends it', async (n) => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '1' }]);
        const orders = await Promise.all(Array.from({ length: n }, () => confirmed(w, [{ itemId: item.id, quantity: '1' }])));
        const answers = await Promise.all(orders.map((o) => reasonOf((async () => {
            await reserveErpSalesOrder(clerk, o.id, { commandId: stockCommand() });
            await dispatchErpSalesOrder(clerk, o.id, { commandId: stockCommand() });
        })())));
        expect(answers.filter((a) => a === 'resolved')).toHaveLength(1);
        expect(new Set(answers.filter((a) => a !== 'resolved'))).toEqual(new Set(['ERP_STOCK_INSUFFICIENT']));
        expect(await prisma.erpSalesOrder.count({ where: { id: { in: orders.map((o) => o.id) }, status: 'DISPATCHED' } })).toBe(1);
        expect(await stock.balance(w.id, item.id)).toBe('0/0');
    });

    it('the same command from two windows moves stock once', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '5' }]);
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const same = { lines: [{ lineId: order.lines[0].id, quantity: '2' }], commandId: stockCommand() };
        const answers = await Promise.all([1, 2, 3].map(() => dispatchErpSalesOrder(clerk, order.id, same)));
        expect(answers.filter((a) => !a.replayed)).toHaveLength(1);
        expect(await stock.balance(w.id, item.id)).toBe('3/3');
    });

    it('stops with the stock journal’s brake, and still answers what was done', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '2' }]);
        const command = { commandId: stockCommand() };
        await reserveErpSalesOrder(clerk, order.id, command);
        mockBrake = false;
        expect((await reserveErpSalesOrder(clerk, order.id, command)).replayed).toBe(true);
        expect(await reasonOf(dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() }))).toBe('ERP_STOCK_WRITES_PAUSED');
    });
});

describe('what comes back', () => {
    it('a customer returns what was delivered; a parcel nobody took is another thing and may go out again', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '6' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '6' }]);
        const lineId = order.lines[0].id;
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const send = (quantity: string) => dispatchErpSalesOrder(clerk, order.id, { lines: [{ lineId, quantity }], commandId: stockCommand() });
        const [taken, refused] = [await send('4'), await send('2')];
        const back = (act: typeof returnErpSalesOrder, quantity: string) => act(clerk, order.id, { lines: [{ lineId, binId: w.a1, quantity }], commandId: stockCommand() });

        expect(await reasonOf(back(returnErpSalesOrder, '1'))).toBe('ERP_SALES_ORDER_NOT_DELIVERED');
        await outcome(order.id, taken.movement.id, 'DELIVERED');
        await outcome(order.id, refused.movement.id, 'UNDELIVERED');
        expect(await reasonOf(back(returnErpSalesOrder, '5'))).toBe('ERP_SALES_ORDER_NOT_DELIVERED');
        expect(await reasonOf(back(returnUndeliveredErpSalesOrder, '3'))).toBe('ERP_SALES_ORDER_OVER_RETURN');
        expect(figures((await back(returnErpSalesOrder, '1')).order)).toEqual({ sent: '6', delivered: '4', returned: '1', undelivered: '0', held: '0', left: '0' });
        const undone = await back(returnUndeliveredErpSalesOrder, '2');
        expect(undone.movement.kind).toBe('UNDELIVERED_RETURN');
        expect([undone.order.status, figures(undone.order)]).toEqual(['PARTIALLY_DISPATCHED', { sent: '6', delivered: '4', returned: '1', undelivered: '2', held: '0', left: '2' }]);
        expect(await stock.balance(w.id, item.id)).toBe('3/0');

        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const resent = await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        expect([resent.order.status, figures(resent.order).sent]).toEqual(['DISPATCHED', '8']);
    });

    it('goods that came back undelivered are never recorded as delivered', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '2' }]);
        const out = await sent(w, item, '2');
        await returnUndeliveredErpSalesOrder(clerk, out.order.id, { lines: [{ lineId: out.order.lines[0].id, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        expect(await reasonOf(outcome(out.order.id, out.movement.id, 'DELIVERED'))).toBe('ERP_DELIVERY_OUTCOME_CAME_BACK');
        const { order } = await outcome(out.order.id, out.movement.id, 'UNDELIVERED');
        expect(figures(order)).toMatchObject({ delivered: '0', undelivered: '1' });
    });

    it('an approved reversal takes the figures back, until an outcome rests on them', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const out = await sent(w, item, '3');
        expect(await reverse(out.movement.id)).toBe('resolved');
        const undone = (await getErpSalesOrder(clerk, out.order.id));
        expect([undone.order.status, undone.order.lines[0].dispatchedQuantity]).toEqual(['CONFIRMED', '0']);
        expect(undone.movements.items.find((m) => m.id === out.movement.id)?.reversedByMovementId).toBeTruthy();
        expect((await stock.balance(w.id, item.id)).split('/')[0]).toBe('5');
        expect(await reasonOf(outcome(out.order.id, out.movement.id, 'DELIVERED'))).toBe('ERP_DELIVERY_OUTCOME_REVERSED');

        const kept = await sent(w, item, '1');
        await outcome(kept.order.id, kept.movement.id, 'DELIVERED');
        expect(await reverse(kept.movement.id)).toBe('ERP_SALES_ORDER_OUTCOME_RECORDED');
        const lineId = kept.order.lines[0].id;
        const back = await returnErpSalesOrder(clerk, kept.order.id, { lines: [{ lineId, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        expect(await reverse(back.movement.id)).toBe('resolved');
        expect(figures((await getErpSalesOrder(clerk, kept.order.id)).order)).toMatchObject({ sent: '1', delivered: '1', returned: '0' });
    });

    it('an outcome is about a dispatch of that order, dated between then and today', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const [a, b] = [await sent(w, item, '1'), await sent(w, item, '1')];
        const tomorrow = stockDayOf(new Date(Date.now() + 86_400_000));
        const before = stockDayOf(new Date(Date.now() - 2 * 86_400_000));
        expect(await reasonOf(outcome(a.order.id, b.movement.id, 'DELIVERED'))).toBe('status-404');
        expect(await reasonOf(outcome(a.order.id, a.movement.id, 'DELIVERED', tomorrow))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(outcome(a.order.id, a.movement.id, 'DELIVERED', before))).toBe('ERP_FIELD_INVALID');
        const race = await Promise.all((['DELIVERED', 'UNDELIVERED'] as const).map((k) => reasonOf(outcome(a.order.id, a.movement.id, k))));
        expect(race.sort()).toEqual(['ERP_DELIVERY_OUTCOME_RECORDED', 'resolved']);
    });
});

describe('the month a delivery belongs to', () => {
    // Two whole months before this one, so the suite reads the same on any day.
    const monthBefore = (code: string): string => stockDayOf(new Date(dayAsDate(periodBounds(code).startsOn).getTime() - 86_400_000)).slice(0, 7);
    const december = monthBefore(today.slice(0, 7));
    const november = monthBefore(december);
    const NOV = periodBounds(november);
    const DEC = periodBounds(december);
    const at = (day: string, utc: string): string => `${day}T${utc}:00.000Z`;
    let item: StockItemRecord;
    let w: StockWarehouse;
    let shop: { id: string };
    const read = (month: string, outletId = shop.id) => readErpDeliveryAttribution(clerk, { month, outletId });
    const send = (quantity: string, orderedDay: string, occurredAt: string, over: Partial<ErpSalesOrderInput> = {}) =>
        sent(w, item, quantity, { orderedDay, outletId: shop.id, ...over }, occurredAt);

    beforeAll(async () => {
        item = await stock.item();
        w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '100' }], new Date(at(`${november}-20`, '06:00')));
        shop = await createErpOutlet(owner, { outletRef: 'WEB-1', outletLabel: 'Synthetic web shop', shopId: 'RF0000001', alternativeRegimeFrom: `${november}-01` });
    });

    it('is the month it was handed over in, not the month it was ordered or sent in', async () => {
        const out = await send('2', `${november}-25`, at(`${november}-28`, '10:00'), { customerOrderRef: 'WEB-77' });
        expect((await read(november)).awaitingOutcome).toBe(1);
        await outcome(out.order.id, out.movement.id, 'DELIVERED', `${december}-02`);
        expect(await read(november)).toMatchObject({ delivered: [], undelivered: [], customerReturns: [], awaitingOutcome: 0 });
        const dec = await read(december);
        expect(dec).toMatchObject({ month: december, outlet: { shopId: 'RF0000001' }, filed: false });
        expect(dec.delivered).toEqual([expect.objectContaining({
            orderId: out.order.id, customerOrderRef: 'WEB-77', orderedDay: `${november}-25`, day: `${december}-02`,
            lines: [expect.objectContaining({ itemSku: item.sku, quantity: '2', orderedQuantity: '2', unitPrice: '10', lineNetMinor: 2000 })],
        })]);
    });

    it('a dispatch after midnight in Sofia belongs to the next month, whatever UTC says', async () => {
        // 22:30 UTC on the last day is past midnight in Sofia, summer or winter.
        const late = await send('1', NOV.endsOn, at(NOV.endsOn, '22:30'));
        expect(await reasonOf(outcome(late.order.id, late.movement.id, 'DELIVERED', NOV.endsOn))).toBe('ERP_FIELD_INVALID');
        const early = await send('1', NOV.endsOn, at(NOV.endsOn, '18:00'));
        expect((await read(november)).awaitingOutcome).toBe(1);
        await outcome(early.order.id, early.movement.id, 'DELIVERED', NOV.endsOn);
        await outcome(late.order.id, late.movement.id, 'DELIVERED', DEC.startsOn);
        expect((await read(november)).delivered.map((d) => d.orderId)).toEqual([early.order.id]);
        expect((await read(december)).delivered.map((d) => d.orderId)).toContain(late.order.id);
        // A return is dated the same way.
        await returnErpSalesOrder(clerk, early.order.id, {
            lines: [{ lineId: early.order.lines[0].id, binId: w.quarantine, quantity: '1' }], occurredAt: at(NOV.endsOn, '22:30'), commandId: stockCommand(),
        });
        expect((await read(november)).customerReturns).toEqual([]);
        expect((await read(december)).customerReturns.map((r) => [r.orderId, r.day])).toEqual([[early.order.id, DEC.startsOn]]);
    });

    it('a delivery in parts is counted part by part, and a return on the day it came back', async () => {
        const order = await confirmed(w, [{ itemId: item.id, quantity: '5' }], { orderedDay: `${november}-26`, outletId: shop.id });
        const lineId = order.lines[0].id;
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const part = (quantity: string, occurredAt: string) => dispatchErpSalesOrder(clerk, order.id, { lines: [{ lineId, quantity }], occurredAt, commandId: stockCommand() });
        const one = await part('3', at(`${november}-27`, '09:00'));
        const two = await part('2', at(`${december}-03`, '09:00'));
        await outcome(order.id, one.movement.id, 'DELIVERED', `${november}-28`);
        await outcome(order.id, two.movement.id, 'DELIVERED', `${december}-04`);
        const back = await returnErpSalesOrder(clerk, order.id, { lines: [{ lineId, binId: w.quarantine, quantity: '1' }], occurredAt: at(`${december}-05`, '09:00'), commandId: stockCommand() });
        const of = async (month: string) => {
            const m = await read(month);
            const quantities = (rows: typeof m.delivered) => rows.filter((r) => r.orderId === order.id).flatMap((r) => r.lines.map((l) => l.quantity));
            return { delivered: quantities(m.delivered), returned: quantities(m.customerReturns), undelivered: quantities(m.undelivered) };
        };
        expect(await of(november)).toEqual({ delivered: ['3'], returned: [], undelivered: [] });
        // The return is its own figure: what was delivered is not made smaller by it.
        expect(await of(december)).toEqual({ delivered: ['2'], returned: ['1'], undelivered: [] });
        expect(await reverse(back.movement.id)).toBe('resolved');
        expect((await of(december)).returned).toEqual([]);
    });

    it('an undelivered order is in its own list and never among the delivered', async () => {
        const out = await send('2', `${december}-01`, at(`${december}-06`, '09:00'));
        await returnUndeliveredErpSalesOrder(clerk, out.order.id, { lines: [{ lineId: out.order.lines[0].id, binId: w.a1, quantity: '2' }], occurredAt: at(`${december}-09`, '09:00'), commandId: stockCommand() });
        await outcome(out.order.id, out.movement.id, 'UNDELIVERED', `${december}-09`);
        const m = await read(december);
        expect(m.undelivered.map((u) => [u.orderId, u.day])).toEqual([[out.order.id, `${december}-09`]]);
        expect([...m.delivered, ...m.customerReturns].map((d) => d.orderId)).not.toContain(out.order.id);
    });

    it('carries no price, anywhere in the answer, to somebody who only moves goods', async () => {
        const out = await send('1', `${december}-01`, at(`${december}-02`, '09:00'));
        await outcome(out.order.id, out.movement.id, 'DELIVERED', `${december}-03`);
        const store: RequestContext = {
            ...clerk,
            appPermissions: {
                ...clerk.appPermissions,
                erp_accounting: { ...clerk.appPermissions.erp_accounting, view: false },
                erp_inventory: { ...clerk.appPermissions.erp_inventory, sales: false },
            },
        };
        const seen: Record<string, unknown[]> = { unitPrice: [], lineNetMinor: [] };
        const answer = await readErpDeliveryAttribution(store, { month: december, outletId: shop.id });
        JSON.stringify(answer, (key, value: unknown) => {
            if (key in seen) seen[key].push(value);
            return value;
        });
        expect(answer.pricesShown).toBe(false);
        expect(answer.delivered.length).toBeGreaterThan(0);
        for (const values of Object.values(seen)) expect([values.length > 0, values.every((v) => v === null)]).toEqual([true, true]);
        expect((await read(december)).delivered[0].lines[0].unitPrice).toBe('10');
    });

    it('is asked only of a shop in the regime, on the days it is in it, and of that shop alone', async () => {
        expect(await reasonOf(read(monthBefore(november)))).toBe('ERP_OUTLET_NOT_IN_REGIME');
        const stall = await createErpOutlet(owner, { outletRef: 'STALL-1', outletLabel: 'Market stall' });
        expect(await reasonOf(read(december, stall.id))).toBe('ERP_OUTLET_NOT_IN_REGIME');
        const second = await createErpOutlet(owner, { outletRef: 'WEB-2', outletLabel: 'Second shop', shopId: 'RF0000002', alternativeRegimeFrom: `${december}-10`, alternativeRegimeTo: `${december}-20` });
        for (const day of ['09', '10', '20', '21']) {
            const out = await send('1', `${december}-08`, at(`${december}-08`, '09:00'), { outletId: second.id });
            await outcome(out.order.id, out.movement.id, 'DELIVERED', `${december}-${day}`);
        }
        const m = await read(december, second.id);
        expect(m.days).toEqual({ from: `${december}-10`, to: `${december}-20` });
        expect(m.delivered.map((d) => d.day)).toEqual([`${december}-10`, `${december}-20`]);
        expect(await reasonOf(read('2026-13'))).toBe('ERP_FIELD_INVALID');
    });
});

describe('what was recorded after the month ended', () => {
    // The month before this one: it has ended on any day the suite runs.
    const month = stockDayOf(new Date(dayAsDate(`${today.slice(0, 7)}-01`).getTime() - 86_400_000)).slice(0, 7);
    const { endsOn } = periodBounds(month);
    /** Before midnight in Sofia on the last day of the month, summer or winter, and after it. The day in UTC is the same. */
    const IN_TIME = `${endsOn}T20:59:00.000Z`;
    const TOO_LATE = `${endsOn}T22:00:00.000Z`;
    let item: StockItemRecord;
    let w: StockWarehouse;
    let shop: { id: string };
    const read = (of = month) => readErpDeliveryAttribution(clerk, { month: of, outletId: shop.id });
    type Month = Awaited<ReturnType<typeof read>>;
    const send = (quantity: string, day: string) => sent(w, item, quantity, { orderedDay: `${month}-02`, outletId: shop.id }, `${day}T18:00:00.000Z`);
    /** The database stamps the moment itself and keeps it: only a test moves one. */
    const recordedAt = (table: 'ErpStockMovement' | 'ErpDeliveryOutcome', movementId: string, at: string) => prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        const key = table === 'ErpStockMovement' ? '"id"' : '"movementId"';
        expect(await tx.$executeRawUnsafe(`UPDATE "${table}" SET "recordedAt" = $1::timestamptz AT TIME ZONE 'UTC' WHERE ${key} = $2`, at, movementId)).toBe(1);
    });
    /** Sent and handed over in the month, and all of it written down by its end. */
    async function inTime(quantity: string) {
        const out = await send(quantity, `${month}-10`);
        await outcome(out.order.id, out.movement.id, 'DELIVERED', `${month}-12`);
        await recordedAt('ErpStockMovement', out.movement.id, IN_TIME);
        await recordedAt('ErpDeliveryOutcome', out.movement.id, IN_TIME);
        return out;
    }
    const giveBack = (order: ErpSalesOrderView) => returnErpSalesOrder(clerk, order.id, {
        lines: [{ lineId: order.lines[0].id, binId: w.quarantine, quantity: '1' }], occurredAt: `${month}-20T09:00:00.000Z`, commandId: stockCommand(),
    });
    const KINDS = ['delivered', 'customerReturns', 'undelivered', 'returnsUndone', 'dispatches'] as const;
    const lateIds = (m: Month) => Object.fromEntries(KINDS.flatMap((k) => (m.recordedLate[k].length > 0 ? [[k, m.recordedLate[k].map((x) => x.movementId)]] : [])));

    beforeEach(async () => {
        item = await stock.item();
        w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '100' }], new Date(`${month}-01T06:00:00.000Z`));
        const n = randomUUID().slice(0, 8);
        shop = await createErpOutlet(owner, { outletRef: `LATE-${n}`, outletLabel: 'Synthetic late shop', shopId: `RF${n}`, alternativeRegimeFrom: `${month}-01` });
    });

    it('turns on midnight in Sofia, not in UTC, and moves no figure', async () => {
        const out = await inTime('2');
        const before = await read();
        expect(before).toMatchObject({ recordedLate: { monthEndedOn: endsOn, count: 0, delivered: [], atMonthEnd: { delivered: 1, customerReturns: 0, undelivered: 0 } } });
        await recordedAt('ErpDeliveryOutcome', out.movement.id, TOO_LATE);
        const after = await read();
        expect(after.recordedLate).toMatchObject({ count: 1, atMonthEnd: { delivered: 0, customerReturns: 0, undelivered: 0 } });
        const next = stockDayOf(new Date(TOO_LATE));
        expect(next > endsOn).toBe(true);
        expect(after.recordedLate.delivered).toEqual([{ ...before.delivered[0], recordedAt: new Date(TOO_LATE), recordedDay: next }]);
        expect({ ...after, recordedLate: null }).toEqual({ ...before, recordedLate: null });
    });

    it('names a dispatch of the last day that was entered later, whatever became of it', async () => {
        await inTime('2');
        const out = await send('3', endsOn);
        const waiting = await read();
        expect(lateIds(waiting)).toEqual({ dispatches: [out.movement.id] });
        expect(waiting.recordedLate.dispatches[0]).toMatchObject({ day: endsOn, orderId: out.order.id, lines: [{ quantity: '3' }] });
        // By itself it is in no list: its result is what the month counts.
        expect(waiting).toMatchObject({ awaitingOutcome: 1, recordedLate: { count: 1, atMonthEnd: { delivered: 1 } } });
        expect(waiting.delivered).toHaveLength(1);
        await outcome(out.order.id, out.movement.id, 'DELIVERED', endsOn);
        const told = await read();
        expect(lateIds(told)).toEqual({ delivered: [out.movement.id], dispatches: [out.movement.id] });
        expect(told).toMatchObject({ awaitingOutcome: 0, recordedLate: { count: 2, atMonthEnd: { delivered: 1 } } });
        expect(told.delivered).toHaveLength(2);
    });

    it('names a delivery in parts part by part', async () => {
        const order = await confirmed(w, [{ itemId: item.id, quantity: '5' }], { orderedDay: `${month}-02`, outletId: shop.id });
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const part = (quantity: string, day: string) => dispatchErpSalesOrder(clerk, order.id, {
            lines: [{ lineId: order.lines[0].id, quantity }], occurredAt: `${month}-${day}T09:00:00.000Z`, commandId: stockCommand(),
        });
        const [one, two] = [await part('3', '05'), await part('2', '06')];
        for (const x of [one, two]) await outcome(order.id, x.movement.id, 'DELIVERED', `${month}-07`);
        await recordedAt('ErpStockMovement', one.movement.id, IN_TIME);
        await recordedAt('ErpDeliveryOutcome', one.movement.id, IN_TIME);
        const m = await read();
        expect(m.delivered.map((d) => d.lines[0].quantity)).toEqual(['3', '2']);
        expect(lateIds(m)).toEqual({ delivered: [two.movement.id], dispatches: [two.movement.id] });
        expect(m.recordedLate.delivered[0].lines[0]).toMatchObject({ quantity: '2', orderedQuantity: '5' });
    });

    it('names a return and an undelivered order entered later, each in its own list', async () => {
        const out = await inTime('4');
        const back = await giveBack(out.order);
        const lost = await send('2', `${month}-15`);
        await recordedAt('ErpStockMovement', lost.movement.id, IN_TIME);
        await returnUndeliveredErpSalesOrder(clerk, lost.order.id, { lines: [{ lineId: lost.order.lines[0].id, binId: w.a1, quantity: '2' }], occurredAt: `${month}-18T09:00:00.000Z`, commandId: stockCommand() });
        await outcome(lost.order.id, lost.movement.id, 'UNDELIVERED', `${month}-18`);
        const m = await read();
        expect(lateIds(m)).toEqual({ customerReturns: [back.movement.id], undelivered: [lost.movement.id] });
        expect(m.recordedLate).toMatchObject({ count: 2, atMonthEnd: { delivered: 1, customerReturns: 0, undelivered: 0 } });
        expect([m.delivered.length, m.customerReturns.length, m.undelivered.length]).toEqual([1, 1, 1]);
    });

    it('names a return the month had and has no longer, and not one it never had', async () => {
        const out = await inTime('4');
        const [had, never] = [await giveBack(out.order), await giveBack(out.order)];
        await recordedAt('ErpStockMovement', had.movement.id, IN_TIME);
        expect([await reverse(had.movement.id), await reverse(never.movement.id)]).toEqual(['resolved', 'resolved']);
        const m = await read();
        expect(m.customerReturns).toEqual([]);
        expect(lateIds(m)).toEqual({ returnsUndone: [had.movement.id] });
        expect(m.recordedLate).toMatchObject({ count: 1, atMonthEnd: { customerReturns: 1 } });
    });

    it('is nothing while the month runs', async () => {
        const now = await sent(w, item, '1', { outletId: shop.id });
        await outcome(now.order.id, now.movement.id, 'DELIVERED');
        const running = await read(today.slice(0, 7));
        expect(running.delivered.map((d) => d.orderId)).toEqual([now.order.id]);
        expect(running.recordedLate).toMatchObject({ count: 0, atMonthEnd: { delivered: 1 } });
        expect((await read()).recordedLate.count).toBe(0);
    });
});

describe('an outlet', () => {
    it('keeps its reference and its shop number, and has a regime only with a number', async () => {
        const made = await createErpOutlet(owner, { outletRef: 'SHOP-9', outletLabel: 'Shop nine' });
        expect(await reasonOf(createErpOutlet(owner, { outletRef: 'SHOP-9', outletLabel: 'Again' }))).toBe('ERP_OUTLET_REF_TAKEN');
        expect(await reasonOf(createErpOutlet(owner, { outletRef: 'Магазин', outletLabel: 'x' }))).toBe('ERP_FIELD_INVALID');
        const change = (expectedVersion: number, over: Partial<Parameters<typeof updateErpOutlet>[2]>) => updateErpOutlet(owner, made.id, { expectedVersion, ...over });
        expect(await reasonOf(change(1, { alternativeRegimeFrom: '2026-01-01' }))).toBe('ERP_FIELD_INVALID');
        expect(await change(1, { shopId: 'RF0000009', alternativeRegimeFrom: '2026-01-01' })).toMatchObject({ version: 2, shopId: 'RF0000009' });
        expect(await reasonOf(change(1, { outletLabel: 'Late' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(change(2, { shopId: 'RF0000010' }))).toBe('ERP_OUTLET_SHOP_ID_FIXED');
        expect(await reasonOf(createErpOutlet(owner, { outletRef: 'SHOP-10', outletLabel: 'x', shopId: 'RF0000009' }))).toBe('ERP_OUTLET_SHOP_ID_TAKEN');
        await expect(prisma.erpOutlet.update({ where: { id: made.id }, data: { shopId: 'RF0000011', version: { increment: 1 } } })).rejects.toThrow('ERP_OUTLET_FIXED');
        await change(2, { status: 'ARCHIVED' });
        const w = await stock.erpWarehouse();
        const item = await stock.item();
        expect(await reasonOf(createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '1' }], { outletId: made.id })))).toBe('ERP_FIELD_INVALID');
    });
});

describe('who may do what', () => {
    it('each act asks its own key, and a warehouse key is not a sales key', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '2' }]);
        const without = (over: { erp_accounting?: object; erp_inventory?: object }): RequestContext => ({
            ...clerk,
            appPermissions: {
                ...clerk.appPermissions,
                erp_accounting: { ...clerk.appPermissions.erp_accounting, ...over.erp_accounting },
                erp_inventory: { ...clerk.appPermissions.erp_inventory, ...over.erp_inventory },
            },
        });
        const store = without({ erp_accounting: { view: false, accounting_manage: false }, erp_inventory: { sales: false } });
        const seller = without({ erp_inventory: { warehouse: false } });
        const command = { commandId: stockCommand() };
        expect(await reasonOf(createErpSalesOrder(store, input(w, [{ itemId: item.id, quantity: '1' }])))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(confirmErpSalesOrder(store, order.id, { expectedVersion: 2 }))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(cancelErpSalesOrder(store, order.id, { expectedVersion: 2, cancelCode: 'OTHER' }))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        const lines = [{ lineId: order.lines[0].id, binId: w.a1, quantity: '1' }];
        const stockActs = [
            reserveErpSalesOrder(seller, order.id, command), releaseErpSalesOrder(seller, order.id, command), dispatchErpSalesOrder(seller, order.id, command),
            returnErpSalesOrder(seller, order.id, { ...command, lines }), returnUndeliveredErpSalesOrder(seller, order.id, { ...command, lines }),
            recordErpDeliveryOutcome(seller, order.id, { ...command, movementId: 'm', outcome: 'DELIVERED' }),
        ];
        expect(await Promise.all(stockActs.map(reasonOf))).toEqual(stockActs.map(() => 'ERP_INVENTORY_WAREHOUSE_REQUIRED'));
        expect(await reasonOf(createErpOutlet(clerk, { outletRef: 'NO-1', outletLabel: 'x' }))).toBe('ERP_INVENTORY_MANAGE_REQUIRED');
        const key = { ...clerk, apiKeyId: 'key-1' } as RequestContext;
        expect(await reasonOf(createErpSalesOrder(key, input(w, [{ itemId: item.id, quantity: '1' }])))).toBe('ERP_PERSON_REQUIRED');
        const blind = without({ erp_inventory: { view: false } });
        const reads = [getErpSalesOrder(blind, order.id), listErpSalesOrders(blind), listErpOutlets(blind), readErpDeliveryAttribution(blind, { month: '2026-01', outletId: 'x' })];
        expect(await Promise.all(reads.map(reasonOf))).toEqual(reads.map(() => 'ERP_INVENTORY_VIEW_REQUIRED'));
        // The store works the order, and reads neither a cost nor the books.
        await reserveErpSalesOrder(store, order.id, command);
        const seen = await getErpSalesOrder(store, order.id);
        expect(seen.invoiceRequests).toBeNull();
        expect(fieldNamesOf(seen).filter((name) => /cost/i.test(name))).toEqual([]);
        for (const person of [reader, auditor]) {
            expect(await reasonOf(reserveErpSalesOrder(person, order.id, command))).toBe('ERP_INVENTORY_WAREHOUSE_REQUIRED');
            expect(await reasonOf(createErpSalesOrder(person, input(w, [{ itemId: item.id, quantity: '1' }])))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        }
    });

    it('another workspace sees nothing, and one without ERP reaches nothing', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const out = await sent(w, item, '1', { outletId: (await createErpOutlet(owner, { outletRef: 'ISO-1', outletLabel: 'x' })).id });
        const two = await world.ctxOf(T2, 'owner2');
        expect(await reasonOf(getErpSalesOrder(two, out.order.id))).toBe('status-404');
        expect(await reasonOf(getErpOutlet(two, out.order.outletId ?? ''))).toBe('status-404');
        expect(await reasonOf(reserveErpSalesOrder(two, out.order.id, { commandId: stockCommand() }))).toBe('status-404');
        expect(await reasonOf(recordErpDeliveryOutcome(two, out.order.id, { movementId: out.movement.id, outcome: 'DELIVERED', commandId: stockCommand() }))).toBe('status-404');
        expect((await listErpSalesOrders(two)).items).toEqual([]);
        expect(await reasonOf(createErpSalesOrder(two, input(w, [{ itemId: item.id, quantity: '1' }])))).toBe('ERP_FIELD_INVALID');
        expect(await runInTenantContext(two, async (db) => [
            await db.erpOutlet.count(), await db.erpSalesOrder.count(), await db.erpSalesOrderLine.count(), await db.erpDeliveryOutcome.count(),
        ])).toEqual([0, 0, 0, 0]);
        await expect(runInTenantContext(two, (db) => db.erpOutlet.create({ data: { tenantId: T1, outletRef: 'X', outletLabel: 'x' } }))).rejects.toThrow(/row-level security/);
        const three = await world.ctxOf(T3, 'owner3');
        const reached = [listErpSalesOrders(three), createErpSalesOrder(three, input(w, [{ itemId: item.id, quantity: '1' }])), listErpOutlets(three)];
        expect(await Promise.all(reached.map(reasonOf))).toEqual(reached.map(() => 'MODULE_NOT_GRANTED'));
    });
});

describe('an invoice moves no stock', () => {
    it('finance asks for the invoice by the order’s number, and the stock stays as it was', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        const { order } = await sent(w, item, '2');
        const before = [await stock.balance(w.id, item.id), await prisma.erpStockMovement.count({ where: { tenantId: T1 } })];
        const book = await createErpBook(clerk, { code: 'SO', entityLabel: 'Synthetic Seller Ltd', taxpayerId: '175074752', openingPeriod: '2026-02' });
        await openErpAreas(prisma, { tenantId: T1, bookId: book.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
        await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-02-01' });
        await bindErpSource(clerk, {
            bookId: book.id, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: order.orderLabel, sourceRevision: 1,
            contractVersion: 'erp-source/1', documentDay: '2026-02-10', currency: 'EUR', lines: [{ label: item.sku, netMinor: order.netMinor!, vatRateBp: 2000 }],
        });
        expect((await getErpSalesOrder(clerk, order.id)).invoiceRequests).toEqual([expect.objectContaining({ sourceRevision: 1, issuer: 'NATIVE_ERP', grossMinor: order.grossMinor })]);
        expect([await stock.balance(w.id, item.id), await prisma.erpStockMovement.count({ where: { tenantId: T1 } })]).toEqual(before);
    });
});

describe('what the database refuses whatever the code does', () => {
    it('keeps what an order says, its steps and its figures', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '9' }]);
        const out = await sent(w, item, '2');
        const { order } = await createErpSalesOrder(clerk, input(w, [{ itemId: item.id, quantity: '2' }]));
        const raw = (sql: string, ...args: unknown[]) => prisma.$executeRawUnsafe(sql, ...args);
        const bump = '"version" = "version" + 1';
        await expect(raw(`UPDATE "ErpSalesOrder" SET "netMinor" = 1, ${bump} WHERE "id" = $1`, order.id)).rejects.toThrow(/ERP_SALES_ORDER_(FIXED|STATE)/);
        await expect(raw(`UPDATE "ErpSalesOrder" SET "status" = 'DISPATCHED', ${bump} WHERE "id" = $1`, order.id)).rejects.toThrow(/ERP_SALES_ORDER_STATE/);
        await expect(raw(`UPDATE "ErpSalesOrder" SET "status" = 'CANCELLED', "cancelCode" = 'OTHER', "cancelledAt" = now(), "cancelledByUserId" = 'x', ${bump} WHERE "id" = $1`, out.order.id)).rejects.toThrow(/ERP_SALES_ORDER_STATE/);
        await expect(raw(`UPDATE "ErpSalesOrderLine" SET "deliveredQuantity" = 1 WHERE "orderId" = $1`, out.order.id)).rejects.toThrow(/ERP_SALES_ORDER_LINE_FIXED/);
        await expect(raw(`UPDATE "ErpSalesOrderLine" SET "unitPrice" = '1' WHERE "orderId" = $1`, order.id)).rejects.toThrow(/ERP_SALES_ORDER_LINE_FIXED/);
        await outcome(out.order.id, out.movement.id, 'DELIVERED');
        await expect(raw(`UPDATE "ErpDeliveryOutcome" SET "outcome" = 'UNDELIVERED' WHERE "orderId" = $1`, out.order.id)).rejects.toThrow(/ERP_DELIVERY_OUTCOME_FIXED/);
        const as = <T>(work: Parameters<typeof runInTenantContext<T>>[1]) => runInTenantContext(owner, work);
        const where = { where: { orderId: out.order.id } };
        await expect(as((db) => db.erpDeliveryOutcome.updateMany({ ...where, data: { outcome: 'UNDELIVERED' } }))).rejects.toThrow(/permission denied/);
        await expect(as((db) => db.erpDeliveryOutcome.deleteMany(where))).rejects.toThrow(/permission denied/);
        await expect(as((db) => db.erpSalesOrder.deleteMany({ where: { id: order.id } }))).rejects.toThrow(/permission denied/);
        await expect(as((db) => db.erpSalesOrderLine.deleteMany(where))).rejects.toThrow(/permission denied/);
    });

    it('lets no other movement take an order’s name or its reservation', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '9' }]);
        const order = await confirmed(w, [{ itemId: item.id, quantity: '2' }]);
        const held = await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const { postStockMovementInTx, runStockTx } = await import('@/app-layer/usecases/erp/stock-journal');
        const place = { itemId: item.id, binId: w.a1, lotId: null, serialId: null };
        const unit = BigInt(1_000_000);
        const post = (kind: 'DISPATCH' | 'RESERVATION', line: { onHandDelta: bigint; reservedDelta: bigint; reservationId?: string | null }, sourceLineId: string | null = order.lines[0].id) =>
            reasonOf(runStockTx(clerk, (db) => postStockMovementInTx(db, clerk, {
                kind, warehouseId: w.id, occurredAt: new Date(), sourceKind: 'SALES_ORDER', sourceId: order.id, commandId: stockCommand(), commandHash: 'a'.repeat(64),
                lines: [{ ...place, ...line, sourceLineId, quantityText: '1', unitCode: 'PCS' }],
            })));
        const zero = BigInt(0);
        // Free stock, no reservation: the order does not reach past what it holds.
        expect(await post('DISPATCH', { onHandDelta: -unit, reservedDelta: zero })).toBe('ERP_SALES_ORDER_SOURCE');
        expect(await post('RESERVATION', { onHandDelta: zero, reservedDelta: unit })).toBe('ERP_SALES_ORDER_OVER_RESERVED');
        expect(await post('DISPATCH', { onHandDelta: -unit, reservedDelta: -unit, reservationId: held.movement.lines[0].reservationId }, null)).toBe('ERP_SALES_ORDER_SOURCE');
        // A direct dispatch cannot use it either.
        expect(await reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId: held.movement.lines[0].reservationId ?? '' }], commandId: stockCommand() }))).toBe('ERP_STOCK_RESERVATION_INVALID');
        expect(await stock.balance(w.id, item.id)).toBe('9/2');
    });
});
