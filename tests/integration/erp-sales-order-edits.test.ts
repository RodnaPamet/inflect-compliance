/**
 * P25.3d2 — A SALES ORDER EDITED AS A DRAFT, and what its screens read
 * (Inflect Business), against the real database with row-level security live.
 *
 * What the part carries: a draft is written again whole and priced again,
 * once per version read; a confirmed order is not; the lines of an earlier
 * revision are never confirmed, held, sent or invoiced; an edited order ships
 * exactly as one that was right the first time; and the read tells a person
 * which lots and numbers are held and out, and offers only what the server
 * would take.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import type { RequestContext } from '@/app-layer/types';
import { stockDayOf } from '@/lib/erp/stock';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { createErpOutlet } from '@/app-layer/usecases/erp/outlets';
import {
    cancelErpSalesOrder, confirmErpSalesOrder, createErpSalesOrder, getErpSalesOrder, listErpSalesOrders, updateErpSalesOrder,
    type ErpSalesOrderInput,
} from '@/app-layer/usecases/erp/sales-orders';
import { dispatchErpSalesOrder, reserveErpSalesOrder, returnUndeliveredErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpse', { explicitT1: true });
const { T1, T2 } = world;
let stock: StockWorld;
let owner: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let customerId = '';
let otherCustomerId = '';

const today = stockDayOf(new Date());
type Lines = ErpSalesOrderInput['lines'];
const content = (w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}): ErpSalesOrderInput =>
    ({ customerId, warehouseId: w.id, orderedDay: today, lines, ...over });
const draft = async (w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}) =>
    (await createErpSalesOrder(clerk, { ...content(w, lines, over), commandId: stockCommand() })).order;

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, clerk, reader] = await Promise.all((['owner', 'clerk', 'reader'] as const).map((p) => world.ctxOf(T1, p)));
    customerId = (await createErpCustomer(owner, { legalName: 'Synthetic Buyer EOOD', countryCode: 'BG' })).id;
    otherCustomerId = (await createErpCustomer(owner, { legalName: 'Synthetic Second Buyer OOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await world.tearDown([...stockTables(prisma), (q) => prisma.erpCustomer.deleteMany(q)]);
    await prisma.$disconnect();
});

describe('editing a draft', () => {
    it('writes the whole order again, priced again, and ships as one that was right the first time', async () => {
        const [a, b] = [await stock.item(), await stock.item()];
        const w = await stock.erpWarehouse((x) => [a, b].map((i) => ({ itemId: i.id, binId: x.a1, quantity: '9' })));
        const outlet = await createErpOutlet(owner, { outletRef: 'EDIT-1', outletLabel: 'Synthetic shop' });
        const first = await draft(w, [{ itemId: a.id, quantity: '4' }, { itemId: b.id, quantity: '1' }]);

        const edited = await updateErpSalesOrder(clerk, first.id, {
            ...content(w, [{ itemId: b.id, quantity: '3', unitPrice: '7.50' }], { customerId: otherCustomerId, customerOrderRef: 'PO-7', outletId: outlet.id }),
            expectedVersion: first.version,
        });
        expect(edited).toMatchObject({
            id: first.id, orderNumber: first.orderNumber, status: 'DRAFT', version: 2, revision: 2, lineCount: 1, netMinor: 2250, grossMinor: 2700,
            customerId: otherCustomerId, customerOrderRef: 'PO-7', outletRef: 'EDIT-1',
        });
        expect(edited.lines.map((l) => [l.lineNo, l.itemId, l.quantityText])).toEqual([[1, b.id, '3']]);

        const row = await prisma.auditLog.findFirst({ where: { tenantId: T1, entityId: first.id, action: 'ERP_SALES_ORDER_EDITED' }, select: { detailsJson: true } });
        expect(row?.detailsJson).toMatchObject({ revision: 2, netMinorBefore: first.netMinor, netMinor: 2250, lineCount: 1 });

        // The lines the edit replaced are nobody's: they are not held, not sent, and do not keep the order open.
        await confirmErpSalesOrder(clerk, first.id, { expectedVersion: 2 });
        const oldLine = first.lines[0].id;
        expect(await reasonOf(reserveErpSalesOrder(clerk, first.id, { lines: [{ lineId: oldLine, quantity: '1' }], commandId: stockCommand() }))).toBe('status-404');
        await reserveErpSalesOrder(clerk, first.id, { commandId: stockCommand() });
        const out = await dispatchErpSalesOrder(clerk, first.id, { commandId: stockCommand() });
        expect(out.order.status).toBe('DISPATCHED');
        expect([await stock.balance(w.id, a.id), await stock.balance(w.id, b.id)]).toEqual(['9/0', '6/0']);
    });

    it('is refused from a version somebody else moved, after the draft, and with what a draft could not say', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '2' }]);
        const edit = (expectedVersion: number, over: Partial<ErpSalesOrderInput> = {}) =>
            updateErpSalesOrder(clerk, order.id, { ...content(w, [{ itemId: item.id, quantity: '5' }], over), expectedVersion });
        expect(await reasonOf(edit(7))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(edit(1, { customerId: 'nobody' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(edit(1, { lines: [{ itemId: item.id, quantity: '0' }] }))).toBe('ERP_SALES_LINE_QUANTITY_INVALID');
        // A refused edit leaves the draft as it was.
        expect((await getErpSalesOrder(clerk, order.id)).order).toMatchObject({ version: 1, revision: 1, netMinor: order.netMinor });

        const confirmed = await confirmErpSalesOrder(clerk, order.id, { expectedVersion: 1 });
        expect(await reasonOf(edit(confirmed.version))).toBe('ERP_SALES_ORDER_STATE');
        const cancelled = await cancelErpSalesOrder(clerk, order.id, { expectedVersion: confirmed.version, cancelCode: 'DUPLICATE' });
        expect(await reasonOf(edit(cancelled.version))).toBe('ERP_SALES_ORDER_STATE');
    });

    it('of ten edits of one version exactly one is written, and never two sets of lines', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '1' }]);
        const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => reasonOf(updateErpSalesOrder(clerk, order.id, {
            ...content(w, [{ itemId: item.id, quantity: String(i + 2) }]), expectedVersion: 1,
        }))));
        expect(answers.filter((x) => x === 'resolved')).toHaveLength(1);
        expect(new Set(answers.filter((x) => x !== 'resolved'))).toEqual(new Set(['ERP_STALE_VERSION']));
        expect(await prisma.erpSalesOrderLine.groupBy({ by: ['revision'], where: { orderId: order.id }, _count: { _all: true }, orderBy: { revision: 'asc' } }))
            .toEqual([{ revision: 1, _count: { _all: 1 } }, { revision: 2, _count: { _all: 1 } }]);
    });

    it('an edit and a confirmation at once: one happens, and what is confirmed is one of the two contents', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '1' }]);
        const answers = await Promise.all([
            reasonOf(updateErpSalesOrder(clerk, order.id, { ...content(w, [{ itemId: item.id, quantity: '8' }]), expectedVersion: 1 })),
            reasonOf(confirmErpSalesOrder(clerk, order.id, { expectedVersion: 1 })),
        ]);
        expect([...answers].sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
        const { order: after } = await getErpSalesOrder(clerk, order.id);
        expect([after.status, after.lines[0].quantityText]).toEqual(answers[0] === 'resolved' ? ['DRAFT', '8'] : ['CONFIRMED', '1']);
    });

    it('asks the sales key of a person, and another workspace’s order is not found', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '1' }]);
        const body = { ...content(w, [{ itemId: item.id, quantity: '2' }]), expectedVersion: 1 };
        expect(await reasonOf(updateErpSalesOrder(reader, order.id, body))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(updateErpSalesOrder({ ...clerk, apiKeyId: 'key-1' } as RequestContext, order.id, body))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(updateErpSalesOrder(await world.ctxOf(T2, 'owner2'), order.id, body))).toBe('status-404');
    });
});

describe('what the database refuses whatever the code does', () => {
    it('writes a draft only as its next revision, and lines only with it', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '2' }]);
        const raw = (sql: string, ...args: unknown[]) => prisma.$executeRawUnsafe(sql, ...args);
        const set = (sql: string) => raw(`UPDATE "ErpSalesOrder" SET ${sql}, "version" = "version" + 1 WHERE "id" = $1`, order.id);
        await expect(set('"netMinor" = 1')).rejects.toThrow(/ERP_SALES_ORDER_FIXED: an edit writes the next revision/);
        await expect(set('"revision" = 3')).rejects.toThrow(/ERP_SALES_ORDER_FIXED: an edit writes the next revision/);
        await expect(set('"revision" = 2, "orderNumber" = 99999')).rejects.toThrow(/ERP_SALES_ORDER_FIXED: what an order says/);
        await expect(set(`"revision" = 2, "customerId" = 'nobody'`)).rejects.toThrow(/ERP_SALES_ORDER_FIXED: the customer/);
        const line = (revision: number, lineNo: number) => raw(
            `INSERT INTO "ErpSalesOrderLine" ("id", "tenantId", "orderId", "revision", "lineNo", "itemId", "itemSku", "unitCode", "quantityText", "baseQuantity", "unitPrice", "netMinor", "vatRateBp")
             SELECT gen_random_uuid()::text, "tenantId", "orderId", ${revision}, ${lineNo}, "itemId", "itemSku", "unitCode", "quantityText", "baseQuantity", "unitPrice", "netMinor", "vatRateBp"
               FROM "ErpSalesOrderLine" WHERE "orderId" = $1 AND "revision" = 1 AND "lineNo" = 1`, order.id);
        await expect(line(2, 1)).rejects.toThrow(/ERP_SALES_ORDER_LINE_FIXED/);
        // An edit whose lines were never written, or a line added beside the ones it counts, is not confirmed.
        await set(`"revision" = 2, "revisedByUserId" = 'x'`);
        await expect(line(1, 2)).rejects.toThrow(/ERP_SALES_ORDER_LINE_FIXED/);
        const confirm = () => set(`"status" = 'CONFIRMED', "confirmRule" = 'AUTHOR_ALLOWED', "confirmedByUserId" = 'x', "confirmedAt" = now()`);
        await expect(confirm()).rejects.toThrow(/ERP_SALES_ORDER_FIXED: the order's lines/);
        await line(2, 1);
        await line(2, 2);
        await expect(confirm()).rejects.toThrow(/ERP_SALES_ORDER_FIXED: the order's lines/);
    });

    it('moves no stock for a line of an earlier revision', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '9' }]);
        const order = await draft(w, [{ itemId: item.id, quantity: '2' }]);
        await updateErpSalesOrder(clerk, order.id, { ...content(w, [{ itemId: item.id, quantity: '2' }]), expectedVersion: 1 });
        await confirmErpSalesOrder(clerk, order.id, { expectedVersion: 2 });
        const { postStockMovementInTx, runStockTx } = await import('@/app-layer/usecases/erp/stock-journal');
        const held = (sourceLineId: string) => reasonOf(runStockTx(clerk, (db) => postStockMovementInTx(db, clerk, {
            kind: 'RESERVATION', warehouseId: w.id, occurredAt: new Date(), sourceKind: 'SALES_ORDER', sourceId: order.id, commandId: stockCommand(), commandHash: 'a'.repeat(64),
            lines: [{ itemId: item.id, binId: w.a1, lotId: null, serialId: null, onHandDelta: BigInt(0), reservedDelta: BigInt(1_000_000), sourceLineId, quantityText: '1', unitCode: 'PCS' }],
        })));
        expect(await held(order.lines[0].id)).toBe('ERP_SALES_ORDER_SOURCE');
        expect(await stock.balance(w.id, item.id)).toBe('9/0');
    });
});

describe('what the screens read', () => {
    it('names who, where, the lots held and the numbers still out, and offers what the server would take', async () => {
        const [lots, serials] = [await stock.item('LOT', { expiry: true }), await stock.item('SERIAL')];
        const w = await stock.erpWarehouse((x) => [
            { itemId: lots.id, binId: x.a1, quantity: '2', lotCode: 'LATE', expiryDay: '2099-12-31' },
            { itemId: lots.id, binId: x.b1, quantity: '3', lotCode: 'SOON', expiryDay: '2099-01-31' },
            ...['S1', 'S2'].map((serialCode) => ({ itemId: serials.id, binId: x.a1, serialCode })),
        ]);
        const order = await draft(w, [{ itemId: lots.id, quantity: '4' }, { itemId: serials.id, quantity: '1' }]);
        const none = { reserve: false, release: false, dispatch: false, returnFromCustomer: false, returnUndelivered: false, releaseBeforeCancel: false,
            close: false, releaseBeforeClose: false, confirmRule: null, confirmRefusal: null };
        const drafted = await getErpSalesOrder(clerk, order.id);
        expect(drafted.can).toEqual({ ...none, edit: true, confirm: true, cancel: true, recordOutcome: true, confirmRule: 'AUTHOR_ALLOWED' });
        expect(drafted.desk).toMatchObject({ customer: { legalName: 'Synthetic Buyer EOOD' }, warehouse: { id: w.id }, held: [], out: [], complete: true });
        expect(drafted.desk.items.find((i) => i.id === lots.id)).toMatchObject({ tracking: 'LOT', expiryTracked: true, baseUnitCode: 'PCS' });
        expect(drafted.desk.units.map((u) => u.unitCode)).toEqual(['PCS']);

        await confirmErpSalesOrder(clerk, order.id, { expectedVersion: 1 });
        expect((await getErpSalesOrder(clerk, order.id)).can).toMatchObject({ edit: false, confirm: false, cancel: true, close: true, reserve: true, release: false, dispatch: false });
        await reserveErpSalesOrder(clerk, order.id, { commandId: stockCommand() });
        const held = await getErpSalesOrder(clerk, order.id);
        expect(held.can).toMatchObject({ cancel: false, close: false, releaseBeforeCancel: true, releaseBeforeClose: true, reserve: false, release: true, dispatch: true });
        expect(held.desk.held.map((h) => [h.lotCode, h.serialCode, h.expiryDay, h.openQuantity])).toEqual([
            ['SOON', null, '2099-01-31', '3'], ['LATE', null, '2099-12-31', '1'], [null, 'S1', null, '1'],
        ]);

        const soon = held.desk.held[0];
        const part = await dispatchErpSalesOrder(clerk, order.id, { reservations: [{ reservationId: soon.reservationId, quantity: '2' }], commandId: stockCommand() });
        await dispatchErpSalesOrder(clerk, order.id, { reservations: [{ reservationId: held.desk.held[2].reservationId }], commandId: stockCommand() });
        const lotLine = order.lines[0].id;
        await returnUndeliveredErpSalesOrder(clerk, order.id, { lines: [{ lineId: lotLine, binId: w.a1, lotCode: 'SOON', quantity: '1' }], commandId: stockCommand() });
        const out = await getErpSalesOrder(clerk, order.id);
        expect(out.desk.held.map((h) => [h.lotCode, h.openQuantity])).toEqual([['SOON', '1'], ['LATE', '1']]);
        expect(out.desk.out.map((o) => [o.lotCode, o.serialCode, o.quantity]).sort()).toEqual([[null, 'S1', '1'], ['SOON', null, '1']]);
        expect(out.can).toMatchObject({ returnUndelivered: true, returnFromCustomer: false });

        // One of the two came back, so that dispatch is not recorded as delivered; the other one is.
        expect(await reasonOf(recordErpDeliveryOutcome(clerk, order.id, { movementId: part.movement.id, outcome: 'DELIVERED', commandId: stockCommand() }))).toBe('ERP_DELIVERY_OUTCOME_CAME_BACK');
        const seen = await getErpSalesOrder(reader, order.id);
        expect(seen.can).toEqual({ ...none, edit: false, confirm: false, cancel: false, recordOutcome: false });
        expect(JSON.stringify([seen, out])).not.toMatch(/cost/i);
    });

    it('lists orders with the customer’s name and the warehouse’s code', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '1' }]);
        const { items } = await listErpSalesOrders(reader, { status: 'DRAFT', warehouseId: w.id });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ id: order.id, customerLabel: 'Synthetic Buyer EOOD' });
        expect(items[0].warehouseCode).toEqual(expect.any(String));
    });
});
