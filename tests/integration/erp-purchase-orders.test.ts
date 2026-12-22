/**
 * P25.1b — PURCHASE ORDERS (Inflect Business), against the real database with
 * row-level security live.
 *
 * What the part carries: an order is priced from the supplier's terms and the
 * item's units, numbered once per workspace, and written once per command; a
 * draft is rewritten whole and every earlier revision keeps its lines;
 * submitting gives ONE named approver one task, and the decision settles it;
 * approval is a second person's and binds to the content they read; what is
 * submitted never changes; an order anything arrived on is closed, never
 * cancelled; received and returned quantities move only with the stock
 * journal; the database refuses what the usecases refuse; another workspace
 * sees nothing and a workspace without ERP reaches nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { createErpItem, createErpSupplier, createErpUnit } from '@/app-layer/usecases/erp/master-records';
import {
    approveErpPurchaseOrder,
    cancelErpPurchaseOrder,
    closeErpPurchaseOrder,
    createErpPurchaseOrder,
    getErpPurchaseOrder,
    listErpPurchaseOrders,
    returnErpPurchaseOrder,
    submitErpPurchaseOrder,
    updateErpPurchaseOrder,
    type ErpPurchaseOrderContentInput,
    type ErpPurchaseOrderView,
} from '@/app-layer/usecases/erp/purchase-orders';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erppo');

let seq = 0;
const cmd = () => `po-${randomUUID().slice(0, 8)}-${++seq}`;

let pieceId = '';
let boxId = '';
let bolts = '';
let paint = '';
let service = '';
let supplierId = '';
let warehouseId = '';
let foreign = { supplierId: '', warehouseId: '', itemId: '' };
let clerk: RequestContext;
let owner: RequestContext;
let controller: RequestContext;

const content = (over: Partial<ErpPurchaseOrderContentInput> = {}): ErpPurchaseOrderContentInput => ({
    supplierId, warehouseId, expectedDay: '2026-04-15',
    lines: [{ itemId: bolts, quantity: '3' }, { itemId: paint, quantity: '1.5', unitPrice: '8.20', vatRateBp: 900 }],
    ...over,
});
async function draft(ctx: RequestContext = clerk, over: Partial<ErpPurchaseOrderContentInput> = {}): Promise<ErpPurchaseOrderView> {
    return (await createErpPurchaseOrder(ctx, { ...content(over), commandId: cmd() })).order;
}
async function submitted(approver = w.user.owner): Promise<ErpPurchaseOrderView> {
    const order = await draft();
    return submitErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, approverUserId: approver });
}
const approval = (o: ErpPurchaseOrderView) => ({ expectedVersion: o.version, expectedContentHash: o.contentHash });
async function approved(): Promise<ErpPurchaseOrderView> {
    const order = await submitted();
    return approveErpPurchaseOrder(owner, order.id, approval(order));
}
const taskOf = (id: string | null) => prisma.task.findUniqueOrThrow({ where: { id: id ?? '' }, include: { links: true } });

async function goods(ctx: RequestContext, sku: string, itemKind: 'GOODS' | 'SERVICE' = 'GOODS', unitId = pieceId): Promise<string> {
    return (await createErpItem(ctx, { sku, itemLabel: `Synthetic ${sku}`, itemKind, unitId, listPrice: '1.00', vatRateBp: 2000 })).id;
}

beforeAll(async () => {
    await w.setUp();
    [clerk, owner, controller] = await Promise.all((['clerk', 'owner', 'controller'] as const).map((p) => w.ctxOf(w.T1, p)));
    pieceId = (await createErpUnit(owner, { unitCode: 'pc', unitLabel: 'Piece', quantityDecimals: 0 })).id;
    boxId = (await createErpUnit(owner, { unitCode: 'box', unitLabel: 'Box', quantityDecimals: 0 })).id;
    const litre = (await createErpUnit(owner, { unitCode: 'l', unitLabel: 'Litre', quantityDecimals: 3 })).id;
    bolts = await goods(owner, 'BOLT-8');
    paint = await goods(owner, 'PAINT-W', 'GOODS', litre);
    service = await goods(owner, 'FITTING', 'SERVICE');
    supplierId = (await createErpSupplier(owner, { legalName: 'Synthetic Supplies EOOD', countryCode: 'BG' })).id;
    warehouseId = (await prisma.erpWarehouse.create({ data: { tenantId: w.T1, warehouseCode: 'SOF-1', warehouseLabel: 'Sofia' } })).id;
    await prisma.erpItemUnitConversion.create({ data: { tenantId: w.T1, itemId: bolts, unitId: boxId, numerator: 100, denominator: 1 } });
    await prisma.erpSupplierItemTerm.create({
        data: { tenantId: w.T1, supplierId, itemId: bolts, supplierSku: 'SUP-B8', purchaseUnitId: boxId, minQuantity: '2', unitPrice: '12.345' },
    });

    const two = await w.ctxOf(w.T2, 'owner2');
    const unit2 = (await createErpUnit(two, { unitCode: 'pc', unitLabel: 'Piece' })).id;
    foreign = {
        supplierId: (await createErpSupplier(two, { legalName: 'Elsewhere EOOD', countryCode: 'BG' })).id,
        warehouseId: (await prisma.erpWarehouse.create({ data: { tenantId: w.T2, warehouseCode: 'VAR-1', warehouseLabel: 'Varna' } })).id,
        itemId: await goods(two, 'ELSE-1', 'GOODS', unit2),
    };
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpPurchaseOrder.deleteMany(q),
        (q) => prisma.erpPurchasingPolicy.deleteMany(q),
        (q) => prisma.erpSupplierItemTerm.deleteMany(q),
        (q) => prisma.erpItemUnitConversion.deleteMany(q),
        (q) => prisma.erpWarehouse.deleteMany(q),
        (q) => prisma.task.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('drafting', () => {
    test('an order is priced from the supplier’s terms, in both units, and read back whole', async () => {
        const order = await draft();
        expect(order).toMatchObject({
            status: 'DRAFT', version: 1, revision: 1, currency: 'EUR', expectedDay: '2026-04-15', lineCount: 2,
            netMinor: 3704 + 1230, vatMinor: 741 + 111, grossMinor: 5786, createdByUserId: w.user.clerk,
        });
        expect(order.orderLabel).toBe(`PO-${String(order.orderNumber).padStart(4, '0')}`);
        expect(order.lines).toMatchObject([
            { lineNo: 1, itemId: bolts, supplierSku: 'SUP-B8', unitCode: 'box', quantityText: '3', baseQuantity: '300', unitPrice: '12.345', netMinor: 3704, remainingQuantity: '300' },
            { lineNo: 2, itemId: paint, supplierSku: null, unitCode: 'l', quantityText: '1.5', baseQuantity: '1.5', unitPrice: '8.2', vatRateBp: 900, receivedQuantity: '0' },
        ]);
        expect('commandHash' in order).toBe(false);
        expect(await getErpPurchaseOrder(await w.ctxOf(w.T1, 'reader'), order.id)).toEqual(order);
        const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_PURCHASE_ORDER_DRAFTED', entityId: order.id } });
        expect(row.detailsJson).toMatchObject({ event: 'erp_purchase_order_drafted', orderNumber: order.orderNumber, netMinor: 4934 });
    });

    test('the same command writes one order, also when two arrive at once, and another content under it is refused', async () => {
        const commandId = cmd();
        const both = await Promise.all([1, 2].map(() => createErpPurchaseOrder(clerk, { ...content(), commandId })));
        expect(both.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(both[0].order.id).toBe(both[1].order.id);
        expect(await prisma.erpPurchaseOrder.count({ where: { tenantId: w.T1, commandId } })).toBe(1);
        expect(await reasonOf(createErpPurchaseOrder(clerk, { ...content({ expectedDay: '2026-04-16' }), commandId }))).toBe('ERP_PURCHASE_ORDER_COMMAND_REUSED');
    });

    test('ten orders created at once take ten numbers in a row', async () => {
        const made = await Promise.all(Array.from({ length: 10 }, () => draft()));
        const numbers = made.map((o) => o.orderNumber).sort((a, b) => a - b);
        expect(new Set(numbers).size).toBe(10);
        expect(numbers[9] - numbers[0]).toBe(9);
    });

    test('what cannot be ordered is refused, and another workspace’s records are not found', async () => {
        const cases: Array<[Partial<ErpPurchaseOrderContentInput>, string]> = [
            [{ supplierId: foreign.supplierId }, 'ERP_FIELD_INVALID'],
            [{ warehouseId: foreign.warehouseId }, 'ERP_FIELD_INVALID'],
            [{ expectedDay: '2026-02-30' }, 'ERP_FIELD_INVALID'],
            [{ lines: [] }, 'ERP_FIELD_INVALID'],
            [{ lines: [{ itemId: foreign.itemId, quantity: '1', unitPrice: '1' }] }, 'ERP_PURCHASE_LINE_ITEM_INVALID'],
            [{ lines: [{ itemId: service, quantity: '1', unitPrice: '1' }] }, 'ERP_PURCHASE_LINE_ITEM_INVALID'],
            [{ lines: [{ itemId: bolts, quantity: '1' }] }, 'ERP_PURCHASE_LINE_BELOW_MINIMUM'],
            [{ lines: [{ itemId: bolts, quantity: '2.5' }] }, 'ERP_PURCHASE_LINE_QUANTITY_TOO_FINE'],
            [{ lines: [{ itemId: paint, quantity: '1' }] }, 'ERP_PURCHASE_LINE_PRICE_REQUIRED'],
            [{ lines: [{ itemId: paint, quantity: '1', unitPrice: '1', unitId: boxId }] }, 'ERP_PURCHASE_LINE_UNIT_NOT_ORDERABLE'],
            [{ currency: 'USD' }, 'ERP_PURCHASE_LINE_PRICE_REQUIRED'],
        ];
        const before = await prisma.erpPurchaseOrder.count({ where: { tenantId: w.T1 } });
        for (const [over, reason] of cases) expect([reason, await reasonOf(draft(clerk, over))]).toEqual([reason, reason]);
        expect(await prisma.erpPurchaseOrder.count({ where: { tenantId: w.T1 } })).toBe(before);
    });

    test('an edit writes a new revision at the version read, and the earlier lines stay', async () => {
        const order = await draft();
        const lines = [{ itemId: bolts, quantity: '4' }];
        const edited = await updateErpPurchaseOrder(clerk, order.id, { ...content({ lines, expectedDay: '2026-05-01' }), expectedVersion: 1 });
        expect(edited).toMatchObject({ version: 2, revision: 2, lineCount: 1, netMinor: 4938, expectedDay: '2026-05-01', orderNumber: order.orderNumber });
        expect(edited.lines).toHaveLength(1);
        expect(edited.contentHash).not.toBe(order.contentHash);
        expect(await prisma.erpPurchaseOrderLine.count({ where: { tenantId: w.T1, orderId: order.id, revision: 1 } })).toBe(2);
        await expect(updateErpPurchaseOrder(clerk, order.id, { ...content(), expectedVersion: 1 }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'ERP_STALE_VERSION', latest: { version: 2 } } });
        // Two edits from the same page: one wins.
        const race = await Promise.all([1, 2].map(() => reasonOf(updateErpPurchaseOrder(clerk, order.id, { ...content(), expectedVersion: 2 }))));
        expect(race.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
    });
});

describe('submission and approval', () => {
    test('the named approver gets one task; approving binds to what was read and settles it', async () => {
        const order = await submitted();
        expect(order).toMatchObject({ status: 'SUBMITTED', version: 2, submittedByUserId: w.user.clerk });
        const task = await taskOf(order.approvalTaskId);
        expect(task).toMatchObject({
            title: `Approve purchase order ${order.orderLabel}`, sourceModule: 'ERP', assigneeUserId: w.user.owner, status: 'OPEN', dueTimeZone: 'Europe/Sofia',
        });
        expect(task.dueOn?.toISOString().slice(0, 10)).toBe('2026-04-15');
        expect(task.links.map((l) => [l.entityType, l.entityId])).toEqual([['PURCHASE_ORDER', order.id]]);

        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { ...approval(order), expectedContentHash: 'a'.repeat(64) }))).toBe('ERP_PURCHASE_ORDER_CONTENT_CHANGED');
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { ...approval(order), expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        const done = await approveErpPurchaseOrder(owner, order.id, approval(order));
        expect(done).toMatchObject({ status: 'APPROVED', version: 3, approvedByUserId: w.user.owner, contentHash: order.contentHash });
        const settled = await taskOf(order.approvalTaskId);
        expect(settled.status).toBe('CLOSED');
        expect(settled.completedAt).not.toBeNull();
        expect(await prisma.task.count({ where: { tenantId: w.T1, links: { some: { entityId: order.id } } } })).toBe(1);
        expect(await reasonOf(updateErpPurchaseOrder(clerk, order.id, { ...content(), expectedVersion: 3 }))).toBe('ERP_PURCHASE_ORDER_STATE');
    });

    test('two approvers at once give one approval', async () => {
        const order = await submitted();
        const race = await Promise.all([owner, controller].map((ctx) => reasonOf(approveErpPurchaseOrder(ctx, order.id, approval(order)))));
        expect(race.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_PURCHASE_ORDER_APPROVED', entityId: order.id } })).toBe(1);
    });

    test('nobody approves what they wrote or submitted, and every refusal is on the trail', async () => {
        // An owner writes; the clerk submits; neither may approve.
        const written = await draft(owner);
        const order = await submitErpPurchaseOrder(clerk, written.id, { expectedVersion: 1, approverUserId: w.user.controller });
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, approval(order)))).toBe('ERP_PURCHASE_ORDER_SECOND_PERSON');
        const own = await draft(clerk);
        const byOwner = await submitErpPurchaseOrder(owner, own.id, { expectedVersion: 1, approverUserId: w.user.controller });
        expect(await reasonOf(approveErpPurchaseOrder(owner, byOwner.id, approval(byOwner)))).toBe('ERP_PURCHASE_ORDER_SECOND_PERSON');
        const denied = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: { in: [order.id, byOwner.id] } }, select: { detailsJson: true } });
        expect(denied).toHaveLength(2);
        expect(JSON.stringify(denied)).toContain('ERP_PURCHASE_ORDER_SECOND_PERSON');
        // The other owner approves.
        await approveErpPurchaseOrder(controller, order.id, approval(order));

        // The database holds the same rule for any writer.
        await expect(prisma.$executeRawUnsafe(
            `UPDATE "ErpPurchaseOrder" SET "status" = 'APPROVED', "approvedByUserId" = $1, "approvedAt" = now(), "version" = "version" + 1 WHERE "id" = $2`, w.user.clerk, byOwner.id,
        )).rejects.toThrow('ErpPurchaseOrder_second_person');
    });

    test('an approver who may not approve is not accepted', async () => {
        const order = await draft();
        for (const userId of [w.user.clerk, w.user.reader, w.user.owner2, 'nobody']) {
            expect(await reasonOf(submitErpPurchaseOrder(clerk, order.id, { expectedVersion: 1, approverUserId: userId }))).toBe('ERP_PURCHASE_APPROVER_INELIGIBLE');
        }
        expect(await prisma.task.count({ where: { tenantId: w.T1, links: { some: { entityId: order.id } } } })).toBe(0);
    });

    test('a returned order is a draft again with its reason, and the next submission is a new task', async () => {
        const order = await submitted();
        expect(await reasonOf(returnErpPurchaseOrder(owner, order.id, { expectedVersion: 2, decisionCode: 'BECAUSE' }))).toBe('ERP_FIELD_INVALID');
        const back = await returnErpPurchaseOrder(owner, order.id, { expectedVersion: 2, decisionCode: 'WRONG_PRICE' });
        expect(back).toMatchObject({ status: 'DRAFT', version: 3, decisionCode: 'WRONG_PRICE', returnedByUserId: w.user.owner, submittedByUserId: null });
        expect((await taskOf(order.approvalTaskId)).status).toBe('CLOSED');
        const edited = await updateErpPurchaseOrder(clerk, order.id, { ...content({ lines: [{ itemId: bolts, quantity: '3', unitPrice: '11' }] }), expectedVersion: 3 });
        const again = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: edited.version, approverUserId: w.user.owner });
        expect(again).toMatchObject({ status: 'SUBMITTED', decisionCode: null, returnedByUserId: null });
        expect(again.approvalTaskId).not.toBe(order.approvalTaskId);
        // The first page's hash is another order's.
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { expectedVersion: again.version, expectedContentHash: order.contentHash }))).toBe('ERP_PURCHASE_ORDER_CONTENT_CHANGED');
        await approveErpPurchaseOrder(owner, order.id, approval(again));
    });

    test('a task completed by hand does not stop the decision', async () => {
        const order = await submitted();
        await prisma.task.update({ where: { id: order.approvalTaskId ?? '' }, data: { status: 'CLOSED', completedAt: new Date() } });
        expect(await approveErpPurchaseOrder(owner, order.id, approval(order))).toMatchObject({ status: 'APPROVED' });
    });
});

describe('ending an order', () => {
    test('a cancellation gives its reason and cancels the open task', async () => {
        const order = await submitted();
        expect(await reasonOf(cancelErpPurchaseOrder(clerk, order.id, { expectedVersion: 2, cancelCode: 'WHATEVER' }))).toBe('ERP_FIELD_INVALID');
        expect(await cancelErpPurchaseOrder(clerk, order.id, { expectedVersion: 2, cancelCode: 'NOT_NEEDED' }))
            .toMatchObject({ status: 'CANCELLED', cancelCode: 'NOT_NEEDED', endedByUserId: w.user.clerk });
        expect((await taskOf(order.approvalTaskId)).status).toBe('CANCELED');
        expect(await reasonOf(cancelErpPurchaseOrder(clerk, order.id, { expectedVersion: 3, cancelCode: 'NOT_NEEDED' }))).toBe('ERP_PURCHASE_ORDER_STATE');
    });

    test('an approved order is closed short; a draft is not; an approval and a cancellation at once give one outcome', async () => {
        const order = await approved();
        expect(await closeErpPurchaseOrder(clerk, order.id, { expectedVersion: order.version, closeCode: 'SUPPLIER_SHORT' })).toMatchObject({ status: 'CLOSED', closeCode: 'SUPPLIER_SHORT' });
        const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_PURCHASE_ORDER_CLOSED', entityId: order.id } });
        expect(row.detailsJson).toMatchObject({ notReceived: [{ lineNo: 1, quantity: '300' }, { lineNo: 2, quantity: '1.5' }] });
        const open = await draft();
        expect(await reasonOf(closeErpPurchaseOrder(clerk, open.id, { expectedVersion: 1, closeCode: 'NOT_NEEDED' }))).toBe('ERP_PURCHASE_ORDER_STATE');

        const raced = await submitted();
        const race = await Promise.all([
            reasonOf(approveErpPurchaseOrder(owner, raced.id, approval(raced))),
            reasonOf(cancelErpPurchaseOrder(clerk, raced.id, { expectedVersion: 2, cancelCode: 'DUPLICATE' })),
        ]);
        expect(race.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
    });
});

describe('who may', () => {
    test('each step needs its key, a person and a workspace that holds ERP', async () => {
        const order = await submitted();
        const reader = await w.ctxOf(w.T1, 'reader');
        const auditor = await w.ctxOf(w.T1, 'auditor');
        for (const ctx of [reader, auditor]) {
            expect(await reasonOf(draft(ctx))).toBe('ERP_INVENTORY_PURCHASING_REQUIRED');
            expect(await reasonOf(cancelErpPurchaseOrder(ctx, order.id, { expectedVersion: 2, cancelCode: 'OTHER' }))).toBe('ERP_INVENTORY_PURCHASING_REQUIRED');
            expect((await listErpPurchaseOrders(ctx, { limit: 1 })).items).toHaveLength(1);
        }
        // The bookkeeper buys and does not approve.
        expect(await reasonOf(approveErpPurchaseOrder(clerk, order.id, approval(order)))).toBe('ERP_INVENTORY_APPROVE_REQUIRED');
        expect(await reasonOf(returnErpPurchaseOrder(clerk, order.id, { expectedVersion: 2, decisionCode: 'OTHER' }))).toBe('ERP_INVENTORY_APPROVE_REQUIRED');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: order.id } })).toBeGreaterThanOrEqual(4);

        const key = { ...owner, apiKeyId: 'synthetic-key' };
        expect(await reasonOf(approveErpPurchaseOrder(key, order.id, approval(order)))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(draft(key))).toBe('ERP_PERSON_REQUIRED');

        const off = await w.ctxOf(w.T3, 'owner3');
        for (const call of [() => listErpPurchaseOrders(off), () => getErpPurchaseOrder(off, order.id), () => draft(off)]) await expect(call()).rejects.toMatchObject({ status: 404 });
    });

    test('another workspace reads and moves nothing, and numbers its own orders', async () => {
        const order = await submitted();
        const two = await w.ctxOf(w.T2, 'owner2');
        expect((await listErpPurchaseOrders(two)).items).toEqual([]);
        for (const call of [
            () => getErpPurchaseOrder(two, order.id), () => approveErpPurchaseOrder(two, order.id, approval(order)),
            () => cancelErpPurchaseOrder(two, order.id, { expectedVersion: 2, cancelCode: 'OTHER' }),
        ]) await expect(call()).rejects.toMatchObject({ status: 404 });
        const theirs = await createErpPurchaseOrder(two, {
            supplierId: foreign.supplierId, warehouseId: foreign.warehouseId, expectedDay: '2026-04-15',
            lines: [{ itemId: foreign.itemId, quantity: '1', unitPrice: '1' }], commandId: cmd(),
        });
        expect(theirs.order.orderNumber).toBe(1);
        // Row-level security: the other workspace's rows are not there, whatever the query asks.
        const seen = await runInTenantContext(two, async (db) => ({
            orders: await db.erpPurchaseOrder.count({ where: { tenantId: w.T1 } }),
            lines: await db.erpPurchaseOrderLine.count({ where: { tenantId: w.T1 } }),
        }));
        expect(seen).toEqual({ orders: 0, lines: 0 });
        const without = await runInTenantContext({ ...owner, heldModules: [] }, (db) => db.erpPurchaseOrder.count({ where: { tenantId: w.T1 } }));
        expect(without).toBe(0);
    });

    test('the list filters and pages', async () => {
        const first = await listErpPurchaseOrders(clerk, { limit: 2, supplierId, warehouseId });
        expect(first.items).toHaveLength(2);
        const second = await listErpPurchaseOrders(clerk, { limit: 2, cursor: first.nextCursor ?? undefined });
        expect(second.items.map((o) => o.id)).not.toEqual(expect.arrayContaining([first.items[0].id]));
        const cancelled = await listErpPurchaseOrders(clerk, { status: 'CANCELLED', limit: 100 });
        expect(new Set(cancelled.items.map((o) => o.status))).toEqual(new Set(['CANCELLED']));
        expect((await listErpPurchaseOrders(clerk, { supplierId: foreign.supplierId })).items).toEqual([]);
    });
});

describe('what the database refuses', () => {
    const raw = (sql: string, ...args: unknown[]) => prisma.$executeRawUnsafe(sql, ...args);

    test('an order’s content, steps and lines hold for any writer', async () => {
        const order = await submitted();
        const bump = `"version" = "version" + 1`;
        await expect(raw(`UPDATE "ErpPurchaseOrder" SET "netMinor" = 1, ${bump} WHERE "id" = $1`, order.id)).rejects.toThrow('ERP_PURCHASE_ORDER_STATE');
        await expect(raw(`UPDATE "ErpPurchaseOrder" SET "status" = 'RECEIVED', ${bump} WHERE "id" = $1`, order.id)).rejects.toThrow('ERP_PURCHASE_ORDER_STATE');
        await expect(raw(
            `UPDATE "ErpPurchaseOrder" SET "status" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now(), "supplierId" = $3, ${bump} WHERE "id" = $1`, order.id, w.user.owner, foreign.supplierId,
        )).rejects.toThrow('ERP_PURCHASE_ORDER_FIXED');
        await expect(raw(
            `UPDATE "ErpPurchaseOrder" SET "status" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now(), "contentHash" = repeat('a', 64), ${bump} WHERE "id" = $1`, order.id, w.user.owner,
        )).rejects.toThrow('ERP_PURCHASE_ORDER_FIXED');
        await expect(raw(`UPDATE "ErpPurchaseOrder" SET "orderNumber" = 99999 WHERE "id" = $1`, order.id)).rejects.toThrow('ERP_PURCHASE_ORDER_FIXED');
        await expect(raw(`UPDATE "ErpPurchaseOrderLine" SET "netMinor" = 1 WHERE "orderId" = $1`, order.id)).rejects.toThrow('ERP_PURCHASE_ORDER_LINE_FIXED');
        await expect(raw(`UPDATE "ErpPurchaseOrderLine" SET "receivedQuantity" = 1 WHERE "orderId" = $1`, order.id)).rejects.toThrow('ERP_PURCHASE_ORDER_LINE_FIXED');
        const extra = { tenantId: w.T1, revision: 1, lineNo: 3, itemId: bolts, unitCode: 'pc', quantityText: '1', baseQuantity: '1', unitPrice: '1', netMinor: 100, vatRateBp: 0 };
        await expect(prisma.erpPurchaseOrderLine.create({ data: { ...extra, orderId: order.id } })).rejects.toThrow('ERP_PURCHASE_ORDER_LINE_FIXED');

        // A line slipped into a draft makes it say something else, so it is never submitted.
        const open = await draft();
        await prisma.erpPurchaseOrderLine.create({ data: { ...extra, orderId: open.id } });
        await expect(submitErpPurchaseOrder(clerk, open.id, { expectedVersion: 1, approverUserId: w.user.owner })).rejects.toThrow('ERP_PURCHASE_ORDER_FIXED');
        await expect(prisma.erpPurchaseOrderLine.create({ data: { ...extra, orderId: open.id, lineNo: 4, itemId: service } })).rejects.toThrow('ERP_PURCHASE_ORDER_LINE_FIXED');
    });

    test('the application deletes no order', async () => {
        const order = await draft();
        await expect(runInTenantContext(owner, (db) => db.erpPurchaseOrder.deleteMany({ where: { id: order.id } }))).rejects.toThrow(/permission denied/);
        await expect(runInTenantContext(owner, (db) => db.erpPurchaseOrderLine.deleteMany({ where: { orderId: order.id } }))).rejects.toThrow(/permission denied/);
    });
});

describe('what the stock journal does to an order', () => {
    /**
     * `erp_purchase_order_apply_line` is attached to the journal's lines when
     * the journal exists (P25.2a). Here it is attached to a stand-in with the
     * columns it reads, in a transaction that is rolled back.
     */
    class Undo extends Error {}
    type Move = (kind: string, qty: string, over?: Partial<{ sourceKind: string; lineId: string; warehouseId: string; itemId: string; reverses: string }>) => Promise<string>;
    async function withJournal(order: ErpPurchaseOrderView, act: (move: Move, state: () => Promise<Record<string, unknown>>) => Promise<void>): Promise<void> {
        const schema = `po_journal_${randomUUID().slice(0, 8)}`;
        const run = prisma.$transaction(async (tx) => {
            for (const sql of [
                `CREATE SCHEMA ${schema}`,
                `CREATE TABLE ${schema}."ErpStockMovement" ("id" text, "tenantId" text, "kind" text, "sourceKind" text, "sourceId" text, "reversesMovementId" text)`,
                `CREATE TABLE ${schema}."ErpStockMovementLine" ("tenantId" text, "movementId" text, "kind" text, "warehouseId" text, "itemId" text, "onHandDelta" numeric(20,6), "sourceLineId" text)`,
                `CREATE TRIGGER apply AFTER INSERT ON ${schema}."ErpStockMovementLine" FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_apply_line()`,
                `SET LOCAL search_path = ${schema}, public`,
            ]) await tx.$executeRawUnsafe(sql);
            const move: Move = async (kind, qty, over = {}) => {
                const id = randomUUID();
                await tx.$executeRawUnsafe('SAVEPOINT step');
                try {
                    await tx.$executeRawUnsafe(`INSERT INTO "ErpStockMovement" VALUES ($1, $2, $3, $4, $5, $6)`, id, w.T1, kind, over.sourceKind ?? 'PURCHASE_ORDER', order.id, over.reverses ?? null);
                    await tx.$executeRawUnsafe(
                        `INSERT INTO "ErpStockMovementLine" VALUES ($1, $2, $3, $4, $5, $6::numeric, $7)`,
                        w.T1, id, kind, over.warehouseId ?? warehouseId, over.itemId ?? bolts, qty, over.lineId ?? order.lines[0].id,
                    );
                    return id;
                } catch (err) {
                    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT step');
                    return /ERP_[A-Z_]+/.exec((err as Error).message)?.[0] ?? (err as Error).message;
                }
            };
            const state = async () => {
                const [row] = await tx.$queryRawUnsafe<Array<Record<string, unknown>>>(
                    `SELECT o."status"::text AS status, o."version", l."receivedQuantity"::float8 AS received, l."returnedQuantity"::float8 AS returned
                       FROM "ErpPurchaseOrder" o JOIN "ErpPurchaseOrderLine" l ON l."orderId" = o."id" AND l."lineNo" = 1 AND l."revision" = o."revision" WHERE o."id" = $1`, order.id,
                );
                return row;
            };
            await act(move, state);
            throw new Undo('undo');
        }, { timeout: 60_000 });
        await expect(run).rejects.toBeInstanceOf(Undo);
    }
    const UUID = /^[0-9a-f-]{36}$/;

    test('receipts, returns to the supplier and their reversals keep the quantities and the status', async () => {
        const order = await approved();
        await withJournal(order, async (move, state) => {
            expect(await state()).toMatchObject({ status: 'APPROVED', version: 3, received: 0 });
            const first = await move('RECEIPT', '120');
            expect(first).toMatch(UUID);
            expect(await state()).toEqual({ status: 'PARTIALLY_RECEIVED', version: 4, received: 120, returned: 0 });
            // More than was ordered is refused while no tolerance is set.
            expect(await move('RECEIPT', '180.000001')).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
            await move('RECEIPT', '180');
            await move('RECEIPT', '1.5', { itemId: paint, lineId: order.lines[1].id });
            expect(await state()).toEqual({ status: 'RECEIVED', version: 6, received: 300, returned: 0 });
            expect(await move('RECEIPT', '1')).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
            // Ten went back: the shortage is open again and a replacement may come.
            const back = await move('SUPPLIER_RETURN', '-10');
            expect(await state()).toEqual({ status: 'PARTIALLY_RECEIVED', version: 7, received: 300, returned: 10 });
            expect(await move('SUPPLIER_RETURN', '-291')).toBe('ERP_PURCHASE_ORDER_OVER_RETURN');
            await move('CORRECTION', '10', { reverses: back });
            expect(await state()).toEqual({ status: 'RECEIVED', version: 8, received: 300, returned: 0 });
            await move('CORRECTION', '-120', { reverses: first });
            expect(await state()).toEqual({ status: 'PARTIALLY_RECEIVED', version: 9, received: 180, returned: 0 });
            // What is not this order's is refused; what is not a purchase is ignored.
            expect(await move('RECEIPT', '1', { itemId: paint })).toBe('ERP_PURCHASE_ORDER_SOURCE');
            expect(await move('RECEIPT', '1', { warehouseId: foreign.warehouseId })).toBe('ERP_PURCHASE_ORDER_SOURCE');
            expect(await move('RECEIPT', '1', { sourceKind: 'MANUAL' })).toMatch(UUID);
            expect(await move('ADJUSTMENT', '1')).toMatch(UUID);
            expect(await state()).toMatchObject({ version: 9 });
        });
    });

    test('nothing is received on an order nobody approved', async () => {
        const order = await submitted();
        await withJournal(order, async (move) => {
            expect(await move('RECEIPT', '1')).toBe('ERP_PURCHASE_ORDER_NOT_OPEN');
        });
    });

    test('the workspace’s tolerance is the most a line takes over what was ordered', async () => {
        await prisma.erpPurchasingPolicy.create({ data: { tenantId: w.T1, quantityToleranceBp: 100 } });
        const order = await approved();
        await withJournal(order, async (move, state) => {
            expect(await move('RECEIPT', '303.000001')).toBe('ERP_PURCHASE_ORDER_OVER_RECEIPT');
            expect(await move('RECEIPT', '303')).toMatch(UUID);
            expect(await state()).toMatchObject({ status: 'PARTIALLY_RECEIVED', received: 303 });
        });
    });

    test('an order something arrived on is closed, never cancelled', async () => {
        const order = await approved();
        // Received outside the stand-in's transaction, so the usecases can read it.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
            await tx.$executeRawUnsafe(`UPDATE "ErpPurchaseOrderLine" SET "receivedQuantity" = 100 WHERE "id" = $1`, order.lines[0].id);
            await tx.$executeRawUnsafe(`UPDATE "ErpPurchaseOrder" SET "status" = 'PARTIALLY_RECEIVED', "version" = "version" + 1 WHERE "id" = $1`, order.id);
        });
        expect(await reasonOf(cancelErpPurchaseOrder(clerk, order.id, { expectedVersion: 4, cancelCode: 'NOT_NEEDED' }))).toBe('ERP_PURCHASE_ORDER_RECEIVED');
        const closed = await closeErpPurchaseOrder(clerk, order.id, { expectedVersion: 4, closeCode: 'SUPPLIER_SHORT' });
        expect(closed).toMatchObject({ status: 'CLOSED' });
        expect(closed.lines[0]).toMatchObject({ receivedQuantity: '100', remainingQuantity: '200' });
    });
});
