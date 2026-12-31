/**
 * P25.1c — REORDER RULES AND PROPOSALS (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: a rule names a supplier the item can be bought from;
 * a person asks a warehouse what it is running low on, counting what is free
 * now, what approved orders will still bring and what other warehouses sent; an item gets ONE open
 * proposal and its buyer one task, however many people ask at once; a proposal
 * becomes ONE draft order, which still needs its approval; a need that is gone
 * or changed is refused with the figures as they are; figures ERP does not
 * keep, or a frozen warehouse's, are never used; the database refuses what the
 * usecases refuse; another workspace sees nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { withSeatsFor } from '../helpers/module-seats';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import {
    approveErpPurchaseOrder,
    cancelErpPurchaseOrder,
    closeErpPurchaseOrder,
    createErpPurchaseOrder,
    getErpPurchaseOrder,
    submitErpPurchaseOrder,
} from '@/app-layer/usecases/erp/purchase-orders';
import {
    dismissErpReorderProposal,
    getErpReorderProposal,
    listErpReorderProposals,
    orderErpReorderProposal,
    requestErpReorderProposals,
} from '@/app-layer/usecases/erp/reorder-proposals';
import { createErpReorderRule, listErpReorderRules, updateErpReorderRule } from '@/app-layer/usecases/erp/reorder-rules';
import { receiveErpPurchaseOrder, returnErpPurchaseOrderToSupplier } from '@/app-layer/usecases/erp/purchase-receipts';
import { reportMissingStock, resolveStockException } from '@/app-layer/usecases/erp/stock-exceptions';
import { receiveErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { dispatchErpStockTransfer, receiveErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { addDays } from '@/lib/erp/sales';
import { stockDayOf } from '@/lib/erp/stock';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpro');
jest.setTimeout(180_000);

const NEXT_WEEK = addDays(stockDayOf(new Date()), 7);
let stock: StockWorld;
let clerk: RequestContext;
let owner: RequestContext;
let controller: RequestContext;
let supplierId: string;

const allSettled = async (n: number, act: (i: number) => Promise<unknown>) => Promise.allSettled(Array.from({ length: n }, (_v, i) => act(i)));

interface LowItem { item: StockItemRecord; warehouse: StockWarehouse; ruleId: string }

/** An item with `onHand` pieces, sold by the box of twelve, and a rule: at 10, buy 30. */
async function lowItem(onHand = 4, over: { min?: string; point?: string; quantity?: string; warehouse?: StockWarehouse } = {}): Promise<LowItem> {
    const item = await stock.item();
    await prisma.erpItemUnitConversion.create({ data: { tenantId: w.T1, itemId: item.id, unitId: stock.boxId, numerator: 12, denominator: 1 } });
    await prisma.erpSupplierItemTerm.create({
        data: { tenantId: w.T1, supplierId, itemId: item.id, supplierSku: `S-${item.sku}`, purchaseUnitId: stock.boxId, minQuantity: over.min ?? '1', unitPrice: '24', leadTimeDays: 5 },
    });
    const warehouse = over.warehouse ?? await stock.erpWarehouse();
    if (onHand > 0) await receive(warehouse, item.id, String(onHand));
    const rule = await createErpReorderRule(clerk, {
        warehouseId: warehouse.id, itemId: item.id, supplierId, reorderPoint: over.point ?? '10', reorderQuantity: over.quantity ?? '30',
    });
    return { item, warehouse, ruleId: rule.id };
}

const receive = (warehouse: StockWarehouse, itemId: string, quantity: string, binId = warehouse.a1) =>
    receiveErpStock(clerk, { warehouseId: warehouse.id, lines: [{ itemId, binId, quantity }], commandId: stockCommand() });

/** Goods arriving on an approved order: one receipt moves the stock and the order's own counter. */
const receiveOrder = (order: { id: string; lines: Array<{ id: string }> }, low: LowItem, quantity: string) =>
    receiveErpPurchaseOrder(clerk, order.id, { lines: [{ orderLineId: order.lines[0].id, binId: low.warehouse.a1, quantity }], commandId: stockCommand() });

const ask = (warehouse: StockWarehouse, ctx = clerk) => requestErpReorderProposals(ctx, { warehouseId: warehouse.id });

async function proposed(low: LowItem) {
    const { proposals } = await ask(low.warehouse);
    const found = proposals.find((p) => p.itemId === low.item.id);
    if (!found) throw new Error('no proposal');
    return found;
}

async function approve(orderId: string) {
    const read = await getErpPurchaseOrder(clerk, orderId);
    const submitted = await submitErpPurchaseOrder(clerk, orderId, { expectedVersion: read.version, approverUserId: w.user.owner });
    return approveErpPurchaseOrder(owner, orderId, { expectedVersion: submitted.version, expectedContentHash: submitted.contentHash! });
}

const freeze = (id: string) => prisma.erpWarehouse.update({
    where: { id }, data: { status: 'FROZEN', frozenAt: new Date(), frozenByUserId: w.user.owner, freezeCode: 'STOCK_COUNT', version: { increment: 1 } },
});
const taskStatus = async (id: string) => (await prisma.task.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

beforeAll(async () => {
    await w.setUp();
    [clerk, owner, controller] = await Promise.all((['clerk', 'owner', 'controller'] as const).map((p) => w.ctxOf(w.T1, p)));
    stock = await stockWorld(prisma, w);
    supplierId = (await createErpSupplier(owner, { legalName: 'Synthetic Supplies EOOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpReorderProposal.deleteMany(q),
        (q) => prisma.erpReorderRule.deleteMany(q),
        (q) => prisma.erpPurchaseOrder.deleteMany(q),
        (q) => prisma.erpSupplierItemTerm.deleteMany(q),
        ...stockTables(prisma),
        (q) => prisma.task.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('rules', () => {
    test('one per warehouse and item, for goods the supplier sells, in the item’s own unit', async () => {
        const { item, warehouse, ruleId } = await lowItem();
        const listed = await listErpReorderRules(clerk, { warehouseId: warehouse.id });
        expect(listed.items).toMatchObject([{ id: ruleId, reorderPoint: '10', reorderQuantity: '30', active: true, version: 1, item: { sku: item.sku } }]);
        const base = { warehouseId: warehouse.id, itemId: item.id, supplierId, reorderPoint: '1', reorderQuantity: '1' };
        await expect(createErpReorderRule(clerk, base)).rejects.toMatchObject({ details: { reason: 'ERP_REORDER_RULE_EXISTS', ruleId } });

        const other = await stock.item();
        expect(await reasonOf(createErpReorderRule(clerk, { ...base, itemId: other.id }))).toBe('ERP_REORDER_TERMS_REQUIRED');
        const service = await prisma.erpItem.create({
            data: { tenantId: w.T1, sku: `FIT-${randomUUID().slice(0, 6)}`, itemLabel: 'Fitting', itemLabelKey: 'fitting', itemKind: 'SERVICE', unitId: stock.unitId, listPrice: '1', vatRateBp: 2000 },
        });
        expect(await reasonOf(createErpReorderRule(clerk, { ...base, itemId: service.id }))).toBe('ERP_ITEM_NOT_GOODS');
        const elsewhere = await stock.erpWarehouse();
        for (const [field, value] of [['reorderPoint', '-1'], ['reorderPoint', '1.5'], ['reorderQuantity', '0'], ['reorderQuantity', '2.5']]) {
            await expect(createErpReorderRule(clerk, { ...base, warehouseId: elsewhere.id, [field]: value }))
                .rejects.toMatchObject({ details: { reason: 'ERP_FIELD_INVALID', field } });
        }
        const foreign = await stock.externalWarehouse(w.T2);
        for (const over of [{ warehouseId: foreign.id }, { itemId: 'nope' }, { supplierId: 'nope' }]) {
            await expect(createErpReorderRule(clerk, { ...base, warehouseId: elsewhere.id, ...over })).rejects.toMatchObject({ status: 404 });
        }
    });

    test('a change names the version read, and a rule comes back only with a supplier that sells the item', async () => {
        const { item, ruleId } = await lowItem();
        const changed = await updateErpReorderRule(clerk, ruleId, { expectedVersion: 1, reorderPoint: '20' });
        expect(changed).toMatchObject({ version: 2, reorderPoint: '20', reorderQuantity: '30' });
        await expect(updateErpReorderRule(clerk, ruleId, { expectedVersion: 1, reorderPoint: '5' }))
            .rejects.toMatchObject({ details: { reason: 'ERP_STALE_VERSION', latest: { version: 2, reorderPoint: '20' } } });
        await updateErpReorderRule(clerk, ruleId, { expectedVersion: 2, active: false });
        await prisma.erpSupplierItemTerm.updateMany({ where: { tenantId: w.T1, itemId: item.id }, data: { active: false, version: { increment: 1 } } });
        expect(await reasonOf(updateErpReorderRule(clerk, ruleId, { expectedVersion: 3, active: true }))).toBe('ERP_REORDER_TERMS_REQUIRED');
    });
});

describe('asking a warehouse', () => {
    test('an item at its reorder point gets a proposal with its figures, and the buyer one task', async () => {
        const low = await lowItem(10);
        const asked = await requestErpReorderProposals(clerk, { warehouseId: low.warehouse.id, buyerUserId: w.user.controller });
        expect(asked).toMatchObject({ created: 1, skipped: [], more: false });
        const [p] = asked.proposals;
        expect(p).toMatchObject({
            itemId: low.item.id, supplierId, ruleId: low.ruleId, status: 'OPEN', version: 1, reorderPoint: '10', reorderQuantity: '30',
            availableQuantity: '10', inboundQuantity: '0', suggestedQuantity: '36', orderUnitCode: 'BOX', orderQuantityText: '3',
            requestedByUserId: w.user.clerk,
        });
        expect(p.proposalLabel).toBe(`RP-${String(p.proposalNumber).padStart(4, '0')}`);
        const task = await prisma.task.findUniqueOrThrow({ where: { id: p.taskId }, include: { links: true } });
        expect(task).toMatchObject({
            assigneeUserId: w.user.controller, sourceModule: 'ERP', status: 'OPEN', createKey: `erp:reorder-proposal:${p.id}`,
            title: `Decide reorder proposal ${p.proposalLabel}: ${low.item.sku} is running low`,
            links: [{ entityType: 'REORDER_PROPOSAL', entityId: p.id }],
        });
        const again = await ask(low.warehouse);
        expect(again).toMatchObject({ created: 0, proposals: [{ id: p.id }] });
        expect(await prisma.task.count({ where: { tenantId: w.T1, createKey: { startsWith: `erp:reorder-proposal:${p.id}` } } })).toBe(1);
    });

    test('ten people asking at once get the same one proposal and one task', async () => {
        const low = await lowItem();
        const asked = await allSettled(10, (i) => ask(low.warehouse, i % 2 ? clerk : owner));
        const ids = asked.map((r) => (r.status === 'fulfilled' ? (r.value as { proposals: Array<{ id: string }> }).proposals.map((p) => p.id) : String(r.reason)));
        expect(new Set(ids.map((x) => JSON.stringify(x))).size).toBe(1);
        const rows = await prisma.erpReorderProposal.findMany({ where: { tenantId: w.T1, itemId: low.item.id } });
        expect(rows).toHaveLength(1);
        expect(ids[0]).toEqual([rows[0].id]);
        expect(await prisma.taskLink.count({ where: { tenantId: w.T1, entityType: 'REORDER_PROPOSAL', entityId: rows[0].id } })).toBe(1);
    });

    test('only what is free counts: reserved and quarantined stock does not', async () => {
        const low = await lowItem(11);
        expect((await ask(low.warehouse)).created).toBe(0);
        await receive(low.warehouse, low.item.id, '50', low.warehouse.quarantine);
        await reserveErpStock(clerk, { warehouseId: low.warehouse.id, lines: [{ itemId: low.item.id, quantity: '3' }], commandId: stockCommand() });
        const asked = await ask(low.warehouse);
        expect(asked).toMatchObject({ created: 1, proposals: [{ availableQuantity: '8' }] });
    });

    test('approved orders count for what they will still bring, and an unapproved one does not', async () => {
        const low = await lowItem(4);
        const { order } = await createErpPurchaseOrder(clerk, {
            supplierId, warehouseId: low.warehouse.id, expectedDay: NEXT_WEEK, lines: [{ itemId: low.item.id, quantity: '1' }], commandId: stockCommand(),
        });
        const first = await proposed(low);
        expect(first).toMatchObject({ inboundQuantity: '0' });
        await dismissErpReorderProposal(clerk, first.id, { expectedVersion: 1, dismissCode: 'ORDERED_ELSEWHERE' });

        const approved = await approve(order.id);
        expect((await ask(low.warehouse)).created).toBe(0);
        // Seven of twelve arrived: five are still to come, eleven are free.
        await receiveOrder(approved, low, '7');
        expect((await getErpPurchaseOrder(clerk, order.id)).lines[0].remainingQuantity).toBe('5');
        expect((await ask(low.warehouse)).created).toBe(0);
        await reserveErpStock(clerk, { warehouseId: low.warehouse.id, lines: [{ itemId: low.item.id, quantity: '6' }], commandId: stockCommand() });
        expect(await proposed(low)).toMatchObject({ availableQuantity: '5', inboundQuantity: '5' });
        // Closed short: nothing more is coming on it.
        const partly = await getErpPurchaseOrder(clerk, order.id);
        await closeErpPurchaseOrder(clerk, order.id, { expectedVersion: partly.version, closeCode: 'SUPPLIER_SHORT' });
        expect((await getErpReorderProposal(clerk, (await proposed(low)).id)).current).toMatchObject({ available: '5', inbound: '0', needed: true });
    });

    test('a delivery in parts moves units from on the way to free, and what goes back to the supplier is on the way again', async () => {
        const low = await lowItem(0, { point: '12', quantity: '12' });
        const { order } = await createErpPurchaseOrder(clerk, {
            supplierId, warehouseId: low.warehouse.id, expectedDay: NEXT_WEEK, lines: [{ itemId: low.item.id, quantity: '1' }], commandId: stockCommand(),
        });
        const approved = await approve(order.id);
        // Twelve on the way and none here is at the point: the proposal keeps the figures it was made with.
        const p = await proposed(low);
        expect(p).toMatchObject({ availableQuantity: '0', inboundQuantity: '12' });
        const current = async () => (await getErpReorderProposal(clerk, p.id)).current;
        await receiveOrder(approved, low, '7');
        expect(await current()).toMatchObject({ available: '7', inbound: '5', inTransit: '0', needed: true });
        const back = { orderLineId: approved.lines[0].id, binId: low.warehouse.a1, quantity: '2' };
        await returnErpPurchaseOrderToSupplier(clerk, order.id, { lines: [back], commandId: stockCommand() });
        expect(await current()).toMatchObject({ available: '5', inbound: '7' });
        await receiveOrder(approved, low, '7');
        expect(await current()).toMatchObject({ available: '12', inbound: '0', needed: true });
        expect(await getErpPurchaseOrder(clerk, order.id)).toMatchObject({ status: 'RECEIVED' });
        expect(await getErpReorderProposal(clerk, p.id)).toMatchObject({ availableQuantity: '0', inboundQuantity: '12' });
    });

    test('goods another warehouse sent are on their way until they arrive, and missing ones are not', async () => {
        const low = await lowItem(4);
        const source = await stock.erpWarehouse((x) => [{ itemId: low.item.id, binId: x.a1, quantity: '40' }]);
        await createErpReorderRule(clerk, { warehouseId: source.id, itemId: low.item.id, supplierId, reorderPoint: '31', reorderQuantity: '30' });
        const open = await proposed(low);
        expect(open).toMatchObject({ availableQuantity: '4', inboundQuantity: '0' });
        const figures = async () => (await getErpReorderProposal(clerk, open.id)).current;

        const sent = await dispatchErpStockTransfer(clerk, {
            fromWarehouseId: source.id, toWarehouseId: low.warehouse.id, lines: [{ itemId: low.item.id, quantity: '10' }], commandId: stockCommand(),
        });
        expect(await figures()).toMatchObject({ available: '4', inbound: '10', inTransit: '10', needed: false });
        // Ordering looks again: the need is gone.
        expect(await reasonOf(orderErpReorderProposal(clerk, open.id, { expectedVersion: 1 }))).toBe('ERP_REORDER_NEED_GONE');
        await dismissErpReorderProposal(clerk, open.id, { expectedVersion: 1, dismissCode: 'NOT_NEEDED' });
        expect(await ask(low.warehouse)).toMatchObject({ created: 0, proposals: [] });
        // They are on the way INTO the one warehouse only: the sender has thirty and nothing coming.
        expect((await ask(source)).proposals).toMatchObject([{ availableQuantity: '30', inboundQuantity: '0' }]);

        const lineId = sent.transfer.lines[0].id;
        await receiveErpStockTransfer(clerk, sent.transfer.id, { lines: [{ transferLineId: lineId, binId: low.warehouse.a1, quantity: '3' }], commandId: stockCommand() });
        expect((await ask(low.warehouse)).created).toBe(0);
        // Five of the seven left cannot be found: seven here and two coming is low again.
        const { exception } = await reportMissingStock(clerk, { transferId: sent.transfer.id, transferLineId: lineId, quantity: '5', commandId: stockCommand() });
        const again = await proposed(low);
        expect(again).toMatchObject({ availableQuantity: '7', inboundQuantity: '2' });
        const audited = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_REORDER_PROPOSED', entityId: again.id }, select: { detailsJson: true } });
        expect(audited.detailsJson).toMatchObject({ available: '7', inbound: '2', inTransit: '2' });
        await resolveStockException(clerk, exception.id, { outcome: 'FOUND', binId: low.warehouse.a1, commandId: stockCommand() });
        expect((await getErpReorderProposal(clerk, again.id)).current).toMatchObject({ available: '12', inbound: '2', inTransit: '2', needed: false });
    });

    test('an item that cannot be bought now is named with why, and the others still get their proposal', async () => {
        const good = await lowItem();
        const bad = await lowItem(2, { warehouse: good.warehouse });
        const noUnit = await lowItem(2, { warehouse: good.warehouse });
        const idle = await lowItem(2, { warehouse: good.warehouse });
        await prisma.erpSupplierItemTerm.updateMany({ where: { tenantId: w.T1, itemId: bad.item.id }, data: { active: false, version: { increment: 1 } } });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
            await tx.$executeRawUnsafe(`UPDATE "ErpItemUnitConversion" SET "active" = false, "retiredAt" = now(), "retiredByUserId" = $2 WHERE "itemId" = $1`, noUnit.item.id, w.user.owner);
        });
        await updateErpReorderRule(clerk, idle.ruleId, { expectedVersion: 1, active: false });
        const gone = await lowItem(2, { warehouse: good.warehouse });
        const other = await createErpSupplier(owner, { legalName: 'Closed Down OOD', countryCode: 'BG' });
        await prisma.erpSupplierItemTerm.create({ data: { tenantId: w.T1, supplierId: other.id, itemId: gone.item.id, purchaseUnitId: stock.unitId, minQuantity: '1', unitPrice: '1' } });
        await updateErpReorderRule(clerk, gone.ruleId, { expectedVersion: 1, supplierId: other.id });
        await prisma.erpSupplier.update({ where: { id: other.id }, data: { status: 'ARCHIVED', version: { increment: 1 } } });
        const asked = await ask(good.warehouse);
        expect(asked.proposals.map((p) => p.itemId)).toEqual([good.item.id]);
        expect(Object.fromEntries(asked.skipped.map((s) => [s.itemId, s.code]))).toEqual({
            [gone.item.id]: 'SUPPLIER_INACTIVE', [bad.item.id]: 'NO_TERMS', [noUnit.item.id]: 'UNIT_NOT_ORDERABLE' });
    });

    test('a frozen warehouse, an archived one and one another system keeps are refused by name', async () => {
        const low = await lowItem();
        const open = await proposed(low);
        await freeze(low.warehouse.id);
        expect(await reasonOf(ask(low.warehouse))).toBe('ERP_WAREHOUSE_FROZEN');
        expect(await reasonOf(orderErpReorderProposal(clerk, open.id, { expectedVersion: 1 }))).toBe('ERP_WAREHOUSE_FROZEN');
        expect((await getErpReorderProposal(clerk, open.id)).current).toBeNull();
        // It is still dismissed: that uses no figure.
        expect(await dismissErpReorderProposal(clerk, open.id, { expectedVersion: 1, dismissCode: 'NOT_NEEDED' })).toMatchObject({ status: 'DISMISSED' });

        const external = await stock.externalWarehouse();
        expect(await reasonOf(ask(external))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        await prisma.erpWarehouse.update({ where: { id: external.id }, data: { status: 'ARCHIVED', version: { increment: 1 } } });
        expect(await reasonOf(ask(external))).toBe('ERP_WAREHOUSE_ARCHIVED');
    });

    test('the buyer is somebody who may purchase here', async () => {
        const low = await lowItem();
        for (const buyerUserId of [w.user.reader, w.user.owner2, 'nobody']) {
            expect(await reasonOf(requestErpReorderProposals(clerk, { warehouseId: low.warehouse.id, buyerUserId }))).toBe('ERP_REORDER_BUYER_INELIGIBLE');
        }
        // With a seat, where ERP is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, w.T1, 'ERP', [w.user.clerk], () =>
            reasonOf(requestErpReorderProposals(clerk, { warehouseId: low.warehouse.id, buyerUserId: w.user.owner })))).toBe('ERP_PERSON_WITHOUT_SEAT');
        expect(await prisma.erpReorderProposal.count({ where: { tenantId: w.T1, itemId: low.item.id } })).toBe(0);
    });
});

describe('ordering', () => {
    test('a proposal becomes one draft order at the supplier’s terms, which still needs its approval', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const { proposal, order, replayed } = await orderErpReorderProposal(owner, p.id, { expectedVersion: 1 });
        expect(replayed).toBe(false);
        expect(order).toMatchObject({
            status: 'DRAFT', supplierId, warehouseId: low.warehouse.id, currency: 'EUR', netMinor: 7200, createdByUserId: w.user.owner,
            expectedDay: addDays(stockDayOf(new Date()), 5),
            lines: [{ itemId: low.item.id, unitCode: 'BOX', quantityText: '3', baseQuantity: '36', supplierSku: `S-${low.item.sku}` }],
        });
        expect(proposal).toMatchObject({ status: 'ORDERED', purchaseOrderId: order.id, decidedByUserId: w.user.owner, version: 2 });
        expect(await taskStatus(p.taskId)).toBe('CLOSED');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: p.id, action: 'ERP_REORDER_PROPOSAL_ORDERED' } })).toBe(1);
        // Whoever wrote it does not approve it.
        const submitted = await submitErpPurchaseOrder(clerk, order.id, { expectedVersion: 1, approverUserId: w.user.controller });
        expect(await reasonOf(approveErpPurchaseOrder(owner, order.id, { expectedVersion: submitted.version, expectedContentHash: submitted.contentHash! })))
            .toBe('ERP_PURCHASE_ORDER_SECOND_PERSON');
    });

    test('ordering ten times at once leaves one order, and every answer names it', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const answers = await allSettled(10, (i) => orderErpReorderProposal(i % 2 ? clerk : owner, p.id, { expectedVersion: 1 }));
        const results = answers.map((r) => (r.status === 'fulfilled' ? (r.value as { order: { id: string }; replayed: boolean }) : { order: { id: String(r.reason) }, replayed: true }));
        expect(new Set(results.map((r) => r.order.id)).size).toBe(1);
        expect(results.filter((r) => !r.replayed)).toHaveLength(1);
        expect(await prisma.erpPurchaseOrderLine.count({ where: { tenantId: w.T1, itemId: low.item.id } })).toBe(1);
        expect(await reasonOf(dismissErpReorderProposal(clerk, p.id, { expectedVersion: 2, dismissCode: 'OTHER' }))).toBe('ERP_STALE_VERSION');
    });

    test('ordering and dismissing at once leave one decision', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const answers = await allSettled(10, (i) => (i % 2
            ? orderErpReorderProposal(clerk, p.id, { expectedVersion: 1 })
            : dismissErpReorderProposal(owner, p.id, { expectedVersion: 1, dismissCode: 'NOT_NEEDED' })));
        const row = await prisma.erpReorderProposal.findUniqueOrThrow({ where: { id: p.id } });
        expect(row.version).toBe(2);
        const orders = await prisma.erpPurchaseOrderLine.count({ where: { tenantId: w.T1, itemId: low.item.id } });
        expect(orders).toBe(row.status === 'ORDERED' ? 1 : 0);
        expect(answers.some((r) => r.status === 'fulfilled')).toBe(true);
    });

    test('the need gone is a 409 with the figures as they are, and writes nothing', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        await receive(low.warehouse, low.item.id, '40');
        await expect(orderErpReorderProposal(clerk, p.id, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 409, details: { reason: 'ERP_REORDER_NEED_GONE', current: { available: '44', inbound: '0', reorderPoint: '10', needed: false } },
        });
        expect((await getErpReorderProposal(clerk, p.id))).toMatchObject({ status: 'OPEN', version: 1, availableQuantity: '4', current: { available: '44', needed: false } });
        expect(await prisma.erpPurchaseOrderLine.count({ where: { tenantId: w.T1, itemId: low.item.id } })).toBe(0);
        expect(await taskStatus(p.taskId)).toBe('OPEN');
    });

    test('a rule taken out of use is a need gone; changed terms are another suggestion', async () => {
        const off = await lowItem();
        const p1 = await proposed(off);
        await updateErpReorderRule(clerk, off.ruleId, { expectedVersion: 1, active: false });
        await expect(orderErpReorderProposal(clerk, p1.id, { expectedVersion: 1 })).rejects.toMatchObject({
            details: { reason: 'ERP_REORDER_NEED_GONE', current: { ruleActive: false, needed: false } },
        });
        const terms = await lowItem();
        const p2 = await proposed(terms);
        await prisma.erpSupplierItemTerm.updateMany({ where: { tenantId: w.T1, itemId: terms.item.id }, data: { minQuantity: '5', version: { increment: 1 } } });
        await expect(orderErpReorderProposal(clerk, p2.id, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 409, details: { reason: 'ERP_REORDER_SUGGESTION_CHANGED', current: { suggestedQuantity: '60', needed: true } },
        });
        await prisma.erpSupplierItemTerm.updateMany({ where: { tenantId: w.T1, itemId: terms.item.id }, data: { active: false, version: { increment: 1 } } });
        await expect(orderErpReorderProposal(clerk, p2.id, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 409, details: { reason: 'ERP_REORDER_NOT_ORDERABLE', code: 'NO_TERMS' },
        });
    });

    test('goods on a draft made from a proposal are not suggested again until it is approved or cancelled', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const { order } = await orderErpReorderProposal(clerk, p.id, { expectedVersion: 1 });
        const asked = await ask(low.warehouse);
        expect(asked).toMatchObject({ created: 0, proposals: [], skipped: [{ itemId: low.item.id, code: 'ORDER_PENDING', purchaseOrderId: order.id }] });
        await cancelErpPurchaseOrder(clerk, order.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' });
        const next = await proposed(low);
        expect(next.id).not.toBe(p.id);
        const second = await orderErpReorderProposal(clerk, next.id, { expectedVersion: 1 });
        await approve(second.order.id);
        // Approved, it is on its way: nothing is short.
        expect(await ask(low.warehouse)).toMatchObject({ created: 0, proposals: [], skipped: [] });
    });

    test('a dismissal gives a listed reason and settles the task; the item may be proposed again', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        await expect(dismissErpReorderProposal(clerk, p.id, { expectedVersion: 1, dismissCode: 'BECAUSE' })).rejects.toMatchObject({ status: 400 });
        expect(await dismissErpReorderProposal(clerk, p.id, { expectedVersion: 1, dismissCode: 'RULE_WRONG' })).toMatchObject({ status: 'DISMISSED', dismissCode: 'RULE_WRONG', version: 2 });
        expect(await taskStatus(p.taskId)).toBe('CANCELED');
        expect(await reasonOf(orderErpReorderProposal(clerk, p.id, { expectedVersion: 2 }))).toBe('ERP_REORDER_PROPOSAL_DISMISSED');
        expect((await proposed(low)).id).not.toBe(p.id);
        const listed = await listErpReorderProposals(clerk, { itemId: low.item.id, pageSize: 1 });
        expect(listed.items).toMatchObject([{ status: 'OPEN' }]);
        const rest = await listErpReorderProposals(clerk, { itemId: low.item.id, pageSize: 1, cursor: listed.nextCursor ?? undefined });
        expect(rest).toMatchObject({ items: [{ id: p.id, status: 'DISMISSED' }], nextCursor: null });
    });

    test('no caller may name an order’s command as a proposal’s', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        expect(await reasonOf(createErpPurchaseOrder(clerk, {
            supplierId, warehouseId: low.warehouse.id, expectedDay: NEXT_WEEK, lines: [{ itemId: low.item.id, quantity: '3' }],
            commandId: `#reorder-proposal:${p.id}`,
        }))).toBe('ERP_COMMAND_ID_REQUIRED');
    });
});

describe('who may', () => {
    test('each act needs its key, a person where it decides, and a workspace that holds ERP', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        for (const person of ['reader', 'auditor'] as const) {
            const ctx = await w.ctxOf(w.T1, person);
            for (const call of [
                () => ask(low.warehouse, ctx), () => orderErpReorderProposal(ctx, p.id, { expectedVersion: 1 }),
                () => dismissErpReorderProposal(ctx, p.id, { expectedVersion: 1, dismissCode: 'OTHER' }),
                () => updateErpReorderRule(ctx, low.ruleId, { expectedVersion: 1, active: false }),
            ]) expect(await reasonOf(call())).toBe('ERP_INVENTORY_PURCHASING_REQUIRED');
            expect(await getErpReorderProposal(ctx, p.id)).toMatchObject({ id: p.id });
            expect((await listErpReorderRules(ctx, { itemId: low.item.id })).items).toHaveLength(1);
        }
        const key = { ...owner, apiKeyId: 'synthetic-key' };
        for (const call of [() => ask(low.warehouse, key), () => orderErpReorderProposal(key, p.id, { expectedVersion: 1 })]) {
            expect(await reasonOf(call())).toBe('ERP_PERSON_REQUIRED');
        }
        const off = await w.ctxOf(w.T3, 'owner3');
        for (const call of [
            () => ask(low.warehouse, off), () => listErpReorderProposals(off), () => listErpReorderRules(off), () => getErpReorderProposal(off, p.id),
        ]) await expect(call()).rejects.toMatchObject({ status: 404 });
    });

    test('another workspace reads and moves nothing', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const two = await w.ctxOf(w.T2, 'owner2');
        expect((await listErpReorderProposals(two)).items).toEqual([]);
        expect((await listErpReorderRules(two)).items).toEqual([]);
        for (const call of [
            () => ask(low.warehouse, two), () => getErpReorderProposal(two, p.id), () => orderErpReorderProposal(two, p.id, { expectedVersion: 1 }),
            () => dismissErpReorderProposal(two, p.id, { expectedVersion: 1, dismissCode: 'OTHER' }),
            () => updateErpReorderRule(two, low.ruleId, { expectedVersion: 1, active: false }),
        ]) await expect(call()).rejects.toMatchObject({ status: 404 });
        const seen = await runInTenantContext(two, async (db) => ({
            rules: await db.erpReorderRule.count({ where: { tenantId: w.T1 } }),
            proposals: await db.erpReorderProposal.count({ where: { tenantId: w.T1 } }),
        }));
        expect(seen).toEqual({ rules: 0, proposals: 0 });
    });
});

describe('the database refuses what the usecases refuse', () => {
    const refusal = async (p: Promise<unknown>): Promise<string> => {
        try {
            await p;
        } catch (err) {
            return /(ERP_[A-Z_]+):|(ErpReorder\w+_shape)|(permission denied|Unique constraint)/.exec(String(err))?.slice(1).find(Boolean) ?? String(err);
        }
        return 'resolved';
    };

    test('a proposal says the same for good, is decided once, and names only its own order', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const set = (sql: string, ...values: unknown[]) => prisma.$executeRawUnsafe(`UPDATE "ErpReorderProposal" SET ${sql} WHERE "id" = '${p.id}'`, ...values);
        const decided = `"decidedByUserId" = 'someone', "decidedAt" = now(), "version" = 2`;
        expect(await refusal(set(`"suggestedQuantity" = 48, "version" = 2`))).toBe('ERP_REORDER_PROPOSAL_FIXED');
        expect(await refusal(set(`"status" = 'DISMISSED', "dismissCode" = 'OTHER', "supplierId" = 'x', ${decided}`))).toBe('ERP_REORDER_PROPOSAL_FIXED');
        expect(await refusal(set(`"status" = 'DISMISSED', "dismissCode" = 'BECAUSE', ${decided}`))).toBe('ErpReorderProposal_shape');
        expect(await refusal(set(`"status" = 'DISMISSED', ${decided}`))).toBe('ErpReorderProposal_shape');
        const { order } = await createErpPurchaseOrder(clerk, {
            supplierId, warehouseId: low.warehouse.id, expectedDay: NEXT_WEEK, lines: [{ itemId: low.item.id, quantity: '3' }], commandId: stockCommand(),
        });
        expect(await refusal(set(`"status" = 'ORDERED', "purchaseOrderId" = $1, ${decided}`, order.id))).toBe('ERP_REORDER_PROPOSAL_ORDER');
        await orderErpReorderProposal(clerk, p.id, { expectedVersion: 1 });
        expect(await refusal(set(`"status" = 'OPEN', "version" = 3, "purchaseOrderId" = NULL, "decidedAt" = NULL, "decidedByUserId" = NULL`))).toBe('ERP_REORDER_PROPOSAL_FIXED');
    });

    test('a second open proposal, one with stock enough, and one for a frozen or foreign warehouse are refused', async () => {
        const low = await lowItem();
        const p = await proposed(low);
        const { warehouse: _w, item: _i, supplier: _s, ...row } = await prisma.erpReorderProposal.findUniqueOrThrow({ where: { id: p.id }, include: { warehouse: true, item: true, supplier: true } });
        const copy = (over: Partial<typeof row>) => prisma.erpReorderProposal.create({ data: { ...row, id: randomUUID(), proposalNumber: 900_000 + Math.floor(Math.random() * 99_999), ...over } });
        expect(await refusal(copy({}))).toBe('Unique constraint');
        await dismissErpReorderProposal(clerk, p.id, { expectedVersion: 1, dismissCode: 'OTHER' });
        expect(await refusal(copy({ availableQuantity: '10.000001' as never }))).toBe('ErpReorderProposal_shape');
        expect(await refusal(copy({ status: 'DISMISSED', dismissCode: 'OTHER', decidedAt: new Date(), decidedByUserId: 'x' }))).toBe('ERP_REORDER_PROPOSAL_FIXED');
        const external = await stock.externalWarehouse();
        expect(await refusal(copy({ warehouseId: external.id }))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        await freeze(low.warehouse.id);
        expect(await refusal(copy({}))).toBe('ERP_WAREHOUSE_FROZEN');
    });

    test('a rule keeps its warehouse and item, and neither table is deleted from by the application', async () => {
        const low = await lowItem();
        await proposed(low);
        expect(await refusal(prisma.$executeRawUnsafe(`UPDATE "ErpReorderRule" SET "itemId" = 'x', "version" = "version" + 1 WHERE "id" = '${low.ruleId}'`))).toBe('ERP_REORDER_RULE_FIXED');
        expect(await refusal(prisma.$executeRawUnsafe(`UPDATE "ErpReorderRule" SET "reorderPoint" = 1 WHERE "id" = '${low.ruleId}'`))).toBe('ERP_REORDER_RULE_FIXED');
        for (const table of ['ErpReorderRule', 'ErpReorderProposal']) {
            expect(await refusal(runInTenantContext(controller, (db) => db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, w.T1)))).toBe('permission denied');
            expect(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, w.T1)).not.toEqual([{ n: 0 }]);
        }
    });
});
