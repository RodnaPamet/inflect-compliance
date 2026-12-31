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
import { withSeatsFor } from '../helpers/module-seats';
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
import { getErpPurchaseOrderForDesk, readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';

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
const approval = (o: ErpPurchaseOrderView) => ({ expectedVersion: o.version, expectedContentHash: o.contentHash! });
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

    test('whoever wrote the current revision neither approves it nor is asked to', async () => {
        const own = await draft(clerk);
        expect(own.revisedByUserId).toBeNull();
        const lines = [{ itemId: paint, quantity: '900', unitPrice: '999.00', vatRateBp: 900 }];
        const edited = await updateErpPurchaseOrder(owner, own.id, { ...content({ lines }), expectedVersion: 1 });
        expect(edited).toMatchObject({ revision: 2, revisedByUserId: w.user.owner });
        expect(await reasonOf(submitErpPurchaseOrder(clerk, own.id, { expectedVersion: edited.version, approverUserId: w.user.owner }))).toBe('ERP_PURCHASE_APPROVER_INELIGIBLE');
        const order = await submitErpPurchaseOrder(clerk, own.id, { expectedVersion: edited.version, approverUserId: w.user.controller });
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, approval(order)))).toBe('ERP_PURCHASE_ORDER_SECOND_PERSON');
        expect((await getErpPurchaseOrderForDesk(owner, order.id)).can.approve).toBe(false);
        expect((await getErpPurchaseOrderForDesk(controller, order.id)).can.approve).toBe(true);

        // The database holds the same rule for any writer, and the editor is the edit's alone to write.
        const set = (columns: string, ...values: string[]) => prisma.$executeRawUnsafe(
            `UPDATE "ErpPurchaseOrder" SET ${columns}, "version" = "version" + 1 WHERE "id" = $1`, order.id, ...values,
        );
        await expect(set(`"status" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now()`, w.user.owner)).rejects.toThrow('ErpPurchaseOrder_editor_not_approver');
        await expect(set(`"status" = 'APPROVED', "approvedByUserId" = $2, "approvedAt" = now(), "revisedByUserId" = 'x'`, w.user.controller)).rejects.toThrow('ERP_PURCHASE_ORDER_FIXED');
        expect((await approveErpPurchaseOrder(controller, order.id, approval(order))).status).toBe('APPROVED');
    });

    test('an edit by a build that names no editor is still its writer’s, also on an order edited before', async () => {
        const own = await draft(clerk);
        const second = await updateErpPurchaseOrder(owner, own.id, { ...content(), expectedVersion: 1 });
        expect(second).toMatchObject({ revision: 2, revisedByUserId: w.user.owner });

        // What the build before the editor was recorded writes: the next revision and its lines, and no editor.
        const lines = await prisma.erpPurchaseOrderLine.findMany({ where: { tenantId: w.T1, orderId: own.id, revision: 2 } });
        const olderBuildEdit = (db: Pick<PrismaClient, 'erpPurchaseOrder' | 'erpPurchaseOrderLine'>, revision: number) => db.erpPurchaseOrder
            .updateMany({ where: { id: own.id, tenantId: w.T1 }, data: { revision, version: { increment: 1 } } })
            .then(() => db.erpPurchaseOrderLine.createMany({ data: lines.map(({ id: _id, ...line }) => ({ ...line, revision })) }));
        await runInTenantContext(controller, (db) => olderBuildEdit(db, 3));

        const third = await getErpPurchaseOrder(clerk, own.id);
        expect(third).toMatchObject({ revision: 3, revisedByUserId: w.user.controller });
        const order = await submitErpPurchaseOrder(clerk, own.id, { expectedVersion: third.version, approverUserId: w.user.owner });
        expect(await reasonOf(approveErpPurchaseOrder(controller, order.id, approval(order)))).toBe('ERP_PURCHASE_ORDER_SECOND_PERSON');
        await expect(prisma.$executeRawUnsafe(
            `UPDATE "ErpPurchaseOrder" SET "status" = 'APPROVED', "approvedByUserId" = $1, "approvedAt" = now(), "version" = "version" + 1 WHERE "id" = $2`, w.user.controller, order.id,
        )).rejects.toThrow('ErpPurchaseOrder_editor_not_approver');

        // An edit no person stands behind names nobody, so nobody approves it.
        const back = await returnErpPurchaseOrder(owner, order.id, { expectedVersion: order.version, decisionCode: 'WRONG_PRICE' });
        await olderBuildEdit(prisma, 4);
        const unnamed = await getErpPurchaseOrder(clerk, own.id);
        expect(unnamed).toMatchObject({ revision: 4, version: back.version + 1, revisedByUserId: null });
        expect(await reasonOf(submitErpPurchaseOrder(clerk, own.id, { expectedVersion: unnamed.version, approverUserId: w.user.owner }))).toBe('ERP_PURCHASE_APPROVER_INELIGIBLE');
    });

    test('an approver who may not approve is not accepted', async () => {
        const order = await draft();
        for (const userId of [w.user.clerk, w.user.reader, w.user.owner2, 'nobody']) {
            expect(await reasonOf(submitErpPurchaseOrder(clerk, order.id, { expectedVersion: 1, approverUserId: userId }))).toBe('ERP_PURCHASE_APPROVER_INELIGIBLE');
        }
        // Nor somebody without a seat, where ERP is bought by the seat (#6939): refused, and not offered.
        await withSeatsFor(prisma, w.T1, 'ERP', [w.user.clerk, w.user.owner], async () => {
            expect(await reasonOf(submitErpPurchaseOrder(clerk, order.id, { expectedVersion: 1, approverUserId: w.user.controller }))).toBe('ERP_PERSON_WITHOUT_SEAT');
            expect((await readErpPurchasingDesk(clerk)).approvers.map((p) => p.id)).toEqual([w.user.owner]);
        });
        expect((await readErpPurchasingDesk(clerk)).approvers.map((p) => p.id)).toContain(w.user.controller);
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
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { expectedVersion: again.version, expectedContentHash: order.contentHash! }))).toBe('ERP_PURCHASE_ORDER_CONTENT_CHANGED');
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

describe('an order something arrived on', () => {
    test('is closed, never cancelled', async () => {
        const order = await approved();
        // The stock journal's own effect is proved in erp-purchase-receipts.test.ts.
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
