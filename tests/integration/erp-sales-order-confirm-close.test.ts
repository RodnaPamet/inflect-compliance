/**
 * P25.3e — WHO CONFIRMS A SALES ORDER, and closing what is not wanted
 * (Inflect Business), against the real database with row-level security live.
 *
 * Owner decision, 2026-12-22: editors enter and confirm unless admins enable
 * a second approver. What the part carries: by default the editor who wrote
 * an order confirms it; while the workspace asks a second person, neither the
 * author nor the last editor does, and somebody without the approval key does
 * not either; a change of the rule and a confirmation never straddle each
 * other; and an order whose rest is not wanted is closed once, with a reason,
 * holding and sending nothing more while what it sent may still come back.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import type { RequestContext } from '@/app-layer/types';
import { stockDayOf } from '@/lib/erp/stock';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { createErpOutlet } from '@/app-layer/usecases/erp/outlets';
import {
    cancelErpSalesOrder, closeErpSalesOrder, confirmErpSalesOrder, createErpSalesOrder, getErpSalesOrder, listErpSalesOrders, updateErpSalesOrder,
    type CloseErpSalesOrderInput, type ErpSalesOrderInput,
} from '@/app-layer/usecases/erp/sales-orders';
import {
    dispatchErpSalesOrder, releaseErpSalesOrder, reserveErpSalesOrder, returnErpSalesOrder, returnUndeliveredErpSalesOrder,
} from '@/app-layer/usecases/erp/sales-order-stock';
import { readErpDeliveryAttribution, recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { decideStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { getErpPurchasingPolicy, setErpPurchasingPolicy } from '@/app-layer/usecases/erp/supplier-terms';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = ledgerWorld(prisma, 'erpsc', { explicitT1: true });
const { T1, T2, T3 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let customerId = '';

const today = stockDayOf(new Date());
type Lines = ErpSalesOrderInput['lines'];
const content = (w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}): ErpSalesOrderInput =>
    ({ customerId, warehouseId: w.id, orderedDay: today, lines, ...over });
const draft = async (w: StockWarehouse, lines: Lines, over: Partial<ErpSalesOrderInput> = {}, by = clerk) =>
    (await createErpSalesOrder(by, { ...content(w, lines, over), commandId: stockCommand() })).order;
const confirm = (by: RequestContext, id: string, expectedVersion = 1) => confirmErpSalesOrder(by, id, { expectedVersion });
const withKeys = (ctx: RequestContext, inventory: Partial<RequestContext['appPermissions']['erp_inventory']>): RequestContext =>
    ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp_inventory: { ...ctx.appPermissions.erp_inventory, ...inventory } } });

/** The workspace's rule, set as the screen sets it: over the policy it read. */
async function askSecondPerson(on: boolean, by = owner) {
    const { version, quantityToleranceBp, priceToleranceBp, amountToleranceMinor } = await getErpPurchasingPolicy(by);
    return setErpPurchasingPolicy(by, { expectedVersion: version, quantityToleranceBp, priceToleranceBp, amountToleranceMinor, salesOrderSecondPerson: on });
}
const denials = (orderId: string) => prisma.auditLog.findMany({
    where: { tenantId: T1, entityId: orderId, action: 'AUTHZ_DENIED' }, select: { userId: true, detailsJson: true }, orderBy: { createdAt: 'asc' },
}).then((rows) => rows.map((r) => [r.userId, (r.detailsJson as { reason?: string }).reason]));

/** A confirmed order for ten of one item, `sent` of them dispatched. */
async function partlySent(sent: string, over: Partial<ErpSalesOrderInput> = {}) {
    const item = await stock.item();
    const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '20' }]);
    const order = await draft(w, [{ itemId: item.id, quantity: '10' }], over);
    await confirm(clerk, order.id);
    const lineId = order.lines[0].id;
    let movementId = '';
    if (sent !== '0') {
        await reserveErpSalesOrder(clerk, order.id, { lines: [{ lineId, quantity: sent }], commandId: stockCommand() });
        movementId = (await dispatchErpSalesOrder(clerk, order.id, { commandId: stockCommand() })).movement.id;
    }
    return { w, item, id: order.id, lineId, movementId, order: (await getErpSalesOrder(clerk, order.id)).order };
}
const close = (by: RequestContext, id: string, expectedVersion: number, over: Partial<CloseErpSalesOrderInput> = {}) =>
    closeErpSalesOrder(by, id, { expectedVersion, closeCode: 'NOT_WANTED', commandId: stockCommand(), ...over });

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    [owner, controller, clerk, reader] = await Promise.all((['owner', 'controller', 'clerk', 'reader'] as const).map((p) => world.ctxOf(T1, p)));
    customerId = (await createErpCustomer(owner, { legalName: 'Synthetic Buyer EOOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await world.tearDown([
        ...stockTables(prisma),
        (q) => prisma.erpPurchasingPolicy.deleteMany(q),
        (q) => prisma.erpCustomer.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('who confirms', () => {
    let item: StockItemRecord;
    let w: StockWarehouse;
    const one = (over: Partial<ErpSalesOrderInput> = {}, by = clerk) => draft(w, [{ itemId: item.id, quantity: '1' }], over, by);
    beforeAll(async () => {
        item = await stock.item();
        w = await stock.erpWarehouse();
    });
    afterEach(() => askSecondPerson(false));

    it('is the editor who wrote it, until the workspace asks a second person', async () => {
        const order = await one();
        expect((await getErpSalesOrder(clerk, order.id)).can).toMatchObject({ confirm: true, confirmRule: 'AUTHOR_ALLOWED', confirmRefusal: null });
        expect(await confirm(clerk, order.id)).toMatchObject({ status: 'CONFIRMED', confirmedByUserId: clerk.userId, confirmRule: 'AUTHOR_ALLOWED' });
        const row = await prisma.auditLog.findFirst({ where: { tenantId: T1, entityId: order.id, action: 'ERP_SALES_ORDER_CONFIRMED' }, select: { detailsJson: true } });
        expect(row?.detailsJson).toMatchObject({ confirmRule: 'AUTHOR_ALLOWED', revision: 1 });
    });

    it('is then an approver who wrote neither the order nor its last edit, and every refusal is recorded', async () => {
        await askSecondPerson(true);
        // Written by an owner, edited by the clerk: neither of them, whatever they hold.
        const order = await one({}, owner);
        await updateErpSalesOrder(clerk, order.id, { ...content(w, [{ itemId: item.id, quantity: '2' }]), expectedVersion: 1 });
        const approvingClerk = withKeys(clerk, { approve: true });
        const other = withKeys(controller, { approve: false });
        expect(await reasonOf(confirm(owner, order.id, 2))).toBe('ERP_SALES_ORDER_SECOND_PERSON');
        expect(await reasonOf(confirm(approvingClerk, order.id, 2))).toBe('ERP_SALES_ORDER_SECOND_PERSON');
        expect(await reasonOf(confirm(other, order.id, 2))).toBe('ERP_INVENTORY_APPROVE_REQUIRED');
        expect(await denials(order.id)).toEqual([
            [owner.userId, 'ERP_SALES_ORDER_SECOND_PERSON'], [clerk.userId, 'ERP_SALES_ORDER_SECOND_PERSON'], [controller.userId, 'ERP_INVENTORY_APPROVE_REQUIRED'],
        ]);
        const offered = await Promise.all([owner, approvingClerk, other, controller].map(async (p) => (await getErpSalesOrder(p, order.id)).can));
        expect(offered.map((c) => [c.confirm, c.confirmRule, c.confirmRefusal])).toEqual([
            [false, 'SECOND_PERSON', 'WROTE_IT'], [false, 'SECOND_PERSON', 'WROTE_IT'], [false, 'SECOND_PERSON', 'NOT_AN_APPROVER'], [true, 'SECOND_PERSON', null],
        ]);
        expect(await confirm(controller, order.id, 2)).toMatchObject({ status: 'CONFIRMED', confirmedByUserId: controller.userId, confirmRule: 'SECOND_PERSON' });
        // Turning the rule off later leaves what was confirmed as it was.
        await askSecondPerson(false);
        expect((await getErpSalesOrder(clerk, order.id)).order.confirmRule).toBe('SECOND_PERSON');
    });

    it('is a rule only a person who manages the stock changes, over the version read, and is audited', async () => {
        const before = await getErpPurchasingPolicy(owner);
        const ask = (by: RequestContext, expectedVersion: number, over: { salesOrderSecondPerson?: boolean } = { salesOrderSecondPerson: true }) =>
            setErpPurchasingPolicy(by, { expectedVersion, quantityToleranceBp: 5, priceToleranceBp: 0, amountToleranceMinor: 0, ...over });
        expect(await reasonOf(ask(clerk, before.version))).toBe('ERP_INVENTORY_MANAGE_REQUIRED');
        expect(await reasonOf(ask({ ...owner, apiKeyId: 'key-1' } as RequestContext, before.version))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(ask(owner, before.version + 3))).toBe('ERP_STALE_VERSION');
        const on = await ask(owner, before.version);
        expect(on).toMatchObject({ salesOrderSecondPerson: true, version: before.version + 1 });
        const row = await prisma.auditLog.findFirst({ where: { tenantId: T1, action: 'ERP_PURCHASING_POLICY_SET' }, orderBy: { createdAt: 'desc' }, select: { detailsJson: true } });
        expect(row?.detailsJson).toMatchObject({ before: { salesOrderSecondPerson: false }, after: { salesOrderSecondPerson: true } });
        // The tolerances page names no rule, so saving there leaves the rule as it is.
        expect(await ask(owner, on.version, {})).toMatchObject({ salesOrderSecondPerson: true, quantityToleranceBp: 5 });
        // Another workspace's rule is its own.
        expect((await getErpPurchasingPolicy(await world.ctxOf(T2, 'owner2'))).salesOrderSecondPerson).toBe(false);
    });

    it('asked of ten orders while the rule is switched on: each confirmation is wholly before it or refused', async () => {
        const orders = await Promise.all(Array.from({ length: 10 }, () => one()));
        const [, ...answers] = await Promise.all([askSecondPerson(true), ...orders.map((o) => reasonOf(confirm(clerk, o.id)))]);
        const rows = await prisma.erpSalesOrder.findMany({ where: { id: { in: orders.map((o) => o.id) } }, select: { id: true, status: true, confirmRule: true } });
        const byId = new Map(rows.map((r) => [r.id, [r.status, r.confirmRule]]));
        for (const [i, order] of orders.entries()) {
            expect(['resolved', 'ERP_SALES_ORDER_SECOND_PERSON']).toContain(answers[i]);
            expect(byId.get(order.id)).toEqual(answers[i] === 'resolved' ? ['CONFIRMED', 'AUTHOR_ALLOWED'] : ['DRAFT', null]);
        }
        // From here on nobody confirms their own.
        expect(await reasonOf(confirm(clerk, (await one()).id))).toBe('ERP_SALES_ORDER_SECOND_PERSON');
    });

    it('is held by the database whatever the code does', async () => {
        const order = await one();
        const raw = (rule: string, by: string) => prisma.$executeRawUnsafe(
            `UPDATE "ErpSalesOrder" SET "status" = 'CONFIRMED', "confirmRule" = $2, "confirmedByUserId" = $3, "confirmedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`,
            order.id, rule, by);
        await expect(raw('SECOND_PERSON', 'x')).rejects.toThrow(/ERP_SALES_ORDER_CONFIRM_RULE/);
        await askSecondPerson(true);
        await expect(raw('AUTHOR_ALLOWED', 'x')).rejects.toThrow(/ERP_SALES_ORDER_CONFIRM_RULE/);
        await expect(raw('SECOND_PERSON', clerk.userId)).rejects.toThrow(/ERP_SALES_ORDER_SECOND_PERSON/);
        await updateErpSalesOrder(controller, order.id, { ...content(w, [{ itemId: item.id, quantity: '2' }]), expectedVersion: 1 });
        for (const by of [clerk.userId, controller.userId]) await expect(raw('SECOND_PERSON', by)).rejects.toThrow(/ERP_SALES_ORDER_SECOND_PERSON/);
        await expect(prisma.$executeRawUnsafe(
            `UPDATE "ErpSalesOrder" SET "revision" = 3, "version" = "version" + 1, "revisedByUserId" = NULL WHERE "id" = $1`, order.id)).rejects.toThrow(/ErpSalesOrder_confirm_shape/);
        expect(await raw('SECOND_PERSON', owner.userId)).toBe(1);
    });

    it('asks the sales key, of a person, in a workspace that has ERP', async () => {
        const order = await one();
        expect(await reasonOf(confirm(reader, order.id))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(confirm(withKeys(owner, { sales: false }), order.id))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(confirm({ ...clerk, apiKeyId: 'key-1' } as RequestContext, order.id))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(confirm(await world.ctxOf(T2, 'owner2'), order.id))).toBe('status-404');
        expect(await reasonOf(confirm(await world.ctxOf(T3, 'owner3'), order.id))).toBe('MODULE_NOT_GRANTED');
    });
});

describe('closing what is not wanted', () => {
    it('ends a partly sent order once, says what was not sent, and keeps its note to the workspace', async () => {
        const { id, order } = await partlySent('4');
        expect(order.status).toBe('PARTIALLY_DISPATCHED');
        const words = 'The buyer took the rest elsewhere';
        const command = { expectedVersion: order.version, closeCode: 'OTHER', note: ` ${words} `, commandId: stockCommand() };
        const first = await closeErpSalesOrder(clerk, id, command);
        expect(first).toMatchObject({ replayed: false, order: { status: 'CLOSED', closeCode: 'OTHER', orderClosingNote: words, closedByUserId: clerk.userId, version: order.version + 1 } });
        expect(first.order.lines[0]).toMatchObject({ dispatchedQuantity: '4', outstandingQuantity: '0', notSentQuantity: '6', unreservedQuantity: '0' });
        expect(await closeErpSalesOrder(clerk, id, command)).toMatchObject({ replayed: true, order: { version: order.version + 1 } });
        expect(await reasonOf(closeErpSalesOrder(clerk, id, { ...command, closeCode: 'NOT_WANTED' }))).toBe('ERP_SALES_ORDER_COMMAND_REUSED');
        expect(await reasonOf(close(clerk, id, order.version + 1))).toBe('ERP_SALES_ORDER_STATE');

        const [stored] = await prisma.$queryRawUnsafe<{ note: string }[]>('SELECT "orderClosingNote" AS note FROM "ErpSalesOrder" WHERE "id" = $1', id);
        expect(stored.note).toMatch(/^v[12]:/);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: id }, select: { action: true, details: true, detailsJson: true, diffJson: true } });
        expect(JSON.stringify(rows)).not.toContain(words);
        expect(rows.find((r) => r.action === 'ERP_SALES_ORDER_CLOSED')?.detailsJson).toMatchObject({ closeCode: 'OTHER', fromStatus: 'PARTIALLY_DISPATCHED', notSent: [{ lineNo: 1, quantity: '6' }] });
        expect((await listErpSalesOrders(reader, { status: 'CLOSED' })).items.map((o) => o.id)).toContain(id);
        expect((await listErpSalesOrders(reader, { status: 'PARTIALLY_DISPATCHED' })).items.map((o) => o.id)).not.toContain(id);
    });

    it('takes a reason, words for another one, the version read, and nothing still held', async () => {
        const { id, order, lineId } = await partlySent('0');
        expect(await reasonOf(close(clerk, id, order.version, { closeCode: 'BECAUSE' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(close(clerk, id, order.version, { closeCode: 'OTHER', note: '  ' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(close(clerk, id, order.version + 5))).toBe('ERP_STALE_VERSION');
        await reserveErpSalesOrder(clerk, id, { lines: [{ lineId, quantity: '3' }], commandId: stockCommand() });
        const held = await getErpSalesOrder(clerk, id);
        expect(held.can).toMatchObject({ close: false, releaseBeforeClose: true });
        expect(await reasonOf(close(clerk, id, held.order.version))).toBe('ERP_SALES_ORDER_RESERVED');
        await releaseErpSalesOrder(clerk, id, { commandId: stockCommand() });
        const free = await getErpSalesOrder(clerk, id);
        expect(free.can).toMatchObject({ close: true, releaseBeforeClose: false });
        expect((await close(clerk, id, free.order.version)).order).toMatchObject({ status: 'CLOSED', orderClosingNote: null });
    });

    it('is not for a draft, a cancelled order or one wholly sent', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const order = await draft(w, [{ itemId: item.id, quantity: '1' }]);
        expect(await reasonOf(close(clerk, order.id, 1))).toBe('ERP_SALES_ORDER_STATE');
        await cancelErpSalesOrder(clerk, order.id, { expectedVersion: 1, cancelCode: 'DUPLICATE' });
        expect(await reasonOf(close(clerk, order.id, 2))).toBe('ERP_SALES_ORDER_STATE');
        const whole = await partlySent('10');
        expect(whole.order.status).toBe('DISPATCHED');
        expect(await reasonOf(close(clerk, whole.id, whole.order.version))).toBe('ERP_SALES_ORDER_STATE');
    });

    it('holds and sends nothing more, and still takes back and records what it sent, in the month it happened', async () => {
        const outlet = await createErpOutlet(owner, { outletRef: 'CLOSE-1', outletLabel: 'Synthetic shop', shopId: 'RF7700001', alternativeRegimeFrom: `${today.slice(0, 7)}-01` });
        const { id, order, w, item, lineId, movementId } = await partlySent('4', { outletId: outlet.id });
        await close(clerk, id, order.version);
        expect(await reasonOf(reserveErpSalesOrder(clerk, id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOT_OPEN');
        expect(await reasonOf(dispatchErpSalesOrder(clerk, id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOT_OPEN');
        expect(await reasonOf(cancelErpSalesOrder(clerk, id, { expectedVersion: order.version + 1, cancelCode: 'DUPLICATE' }))).toBe('ERP_SALES_ORDER_STATE');

        const month = { month: today.slice(0, 7), outletId: outlet.id };
        expect(await readErpDeliveryAttribution(clerk, month)).toMatchObject({ awaitingOutcome: 1, delivered: [] });
        await recordErpDeliveryOutcome(clerk, id, { movementId, outcome: 'DELIVERED', commandId: stockCommand() });
        const back = await returnErpSalesOrder(clerk, id, { lines: [{ lineId, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        expect(back.order).toMatchObject({ status: 'CLOSED' });
        expect(back.order.lines[0]).toMatchObject({ deliveredQuantity: '4', returnedQuantity: '1', outstandingQuantity: '0', notSentQuantity: '6' });
        expect(await stock.balance(w.id, item.id)).toBe('17/0');
        const read = await readErpDeliveryAttribution(clerk, month);
        expect(read).toMatchObject({ awaitingOutcome: 0, delivered: [{ orderId: id, lines: [{ quantity: '4' }] }], customerReturns: [{ orderId: id, lines: [{ quantity: '1' }] }] });
    });

    it('takes back a parcel nobody received, and undoes a dispatch written in error, staying closed', async () => {
        const parcel = await partlySent('4');
        await close(clerk, parcel.id, parcel.order.version);
        const undelivered = await returnUndeliveredErpSalesOrder(clerk, parcel.id, { lines: [{ lineId: parcel.lineId, binId: parcel.w.a1, quantity: '4' }], commandId: stockCommand() });
        expect(undelivered.order).toMatchObject({ status: 'CLOSED' });
        expect(undelivered.order.lines[0]).toMatchObject({ undeliveredQuantity: '4', notSentQuantity: '10' });

        const wrong = await partlySent('4');
        await close(clerk, wrong.id, wrong.order.version);
        const { correction } = await prepareStockReversal(owner, { movementId: wrong.movementId, commandId: stockCommand() });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        const { order } = await getErpSalesOrder(clerk, wrong.id);
        expect([order.status, order.lines[0].dispatchedQuantity, order.lines[0].notSentQuantity]).toEqual(['CLOSED', '0', '10']);
        expect(await stock.balance(wrong.w.id, wrong.item.id)).toBe('20/0');
    });

    it('at once with holding stock: the order is closed with nothing held, or held and still open', async () => {
        for (let round = 0; round < 5; round += 1) {
            const { id, order, lineId } = await partlySent('0');
            const answers = await Promise.all([
                reasonOf(close(clerk, id, order.version)),
                ...Array.from({ length: 4 }, () => reasonOf(reserveErpSalesOrder(clerk, id, { lines: [{ lineId, quantity: '1' }], commandId: stockCommand() }))),
            ]);
            const after = (await getErpSalesOrder(clerk, id)).order;
            const held = Number(after.lines[0].reservedQuantity);
            if (answers[0] === 'resolved') expect([after.status, held]).toEqual(['CLOSED', 0]);
            else expect([after.status, held > 0]).toEqual(['CONFIRMED', true]);
            expect(held).toBe(answers.slice(1).filter((x) => x === 'resolved').length);
        }
    });

    it('asked ten times at once it happens once', async () => {
        const { id, order } = await partlySent('4');
        const commandId = stockCommand();
        const same = await Promise.all(Array.from({ length: 10 }, () => close(clerk, id, order.version, { commandId })));
        expect(same.filter((a) => !a.replayed)).toHaveLength(1);
        const other = await partlySent('4');
        const answers = await Promise.all(Array.from({ length: 10 }, () => reasonOf(close(clerk, other.id, other.order.version))));
        expect(answers.filter((x) => x === 'resolved')).toHaveLength(1);
        expect(new Set(answers.filter((x) => x !== 'resolved'))).toEqual(new Set(['ERP_STALE_VERSION']));
    });

    it('asks the sales key, of a person, and another workspace’s order is not found', async () => {
        const { id, order } = await partlySent('0');
        expect(await reasonOf(close(reader, id, order.version))).toBe('ERP_INVENTORY_SALES_REQUIRED');
        expect(await reasonOf(close({ ...clerk, apiKeyId: 'key-1' } as RequestContext, id, order.version))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(close(await world.ctxOf(T2, 'owner2'), id, order.version))).toBe('status-404');
        expect(await reasonOf(close(await world.ctxOf(T3, 'owner3'), id, order.version))).toBe('MODULE_NOT_GRANTED');
    });

    it('is held by the database whatever the code does', async () => {
        const { id, order, lineId, w, item } = await partlySent('0');
        const set = (target: string, sql: string) => prisma.$executeRawUnsafe(`UPDATE "ErpSalesOrder" SET ${sql}, "version" = "version" + 1 WHERE "id" = $1`, target);
        const closing = (code: string) => `"status" = 'CLOSED', "closeCode" = '${code}', "closedByUserId" = 'x', "closedAt" = now(), "closeCommandId" = gen_random_uuid()::text, "closeCommandHash" = repeat('a', 64)`;
        await expect(set(id, `"status" = 'CLOSED'`)).rejects.toThrow(/ErpSalesOrder_close_shape/);
        await expect(set(id, closing('OTHER'))).rejects.toThrow(/ErpSalesOrder_close_shape/);
        await expect(set(id, `${closing('NOT_WANTED')}, "netMinor" = 1`)).rejects.toThrow(/ERP_SALES_ORDER_FIXED/);
        await reserveErpSalesOrder(clerk, id, { lines: [{ lineId, quantity: '1' }], commandId: stockCommand() });
        await expect(set(id, closing('NOT_WANTED'))).rejects.toThrow(/ERP_SALES_ORDER_RESERVED/);
        await releaseErpSalesOrder(clerk, id, { commandId: stockCommand() });
        expect(await set(id, closing('NOT_WANTED'))).toBe(1);
        await expect(set(id, `"status" = 'CONFIRMED'`)).rejects.toThrow(/ERP_SALES_ORDER_STATE/);
        await expect(set(id, `"closeCode" = 'NOT_AVAILABLE'`)).rejects.toThrow(/ERP_SALES_ORDER_STATE/);

        const { postStockMovementInTx, runStockTx } = await import('@/app-layer/usecases/erp/stock-journal');
        expect(await reasonOf(runStockTx(clerk, (db) => postStockMovementInTx(db, clerk, {
            kind: 'RESERVATION', warehouseId: w.id, occurredAt: new Date(), sourceKind: 'SALES_ORDER', sourceId: order.id, commandId: stockCommand(), commandHash: 'a'.repeat(64),
            lines: [{ itemId: item.id, binId: w.a1, lotId: null, serialId: null, onHandDelta: BigInt(0), reservedDelta: BigInt(1_000_000), sourceLineId: lineId, quantityText: '1', unitCode: 'PCS' }],
        })))).toBe('ERP_SALES_ORDER_NOT_OPEN');
    });
});
