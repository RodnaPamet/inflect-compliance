/**
 * Reading what stock is worth (Inflect Business P26.1): one story of goods
 * bought, shared freight, sold, written down and waiting, read back as the
 * screens read it, over the real database.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { COST_ACCOUNTS, costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import type { StockItemRecord, StockWarehouse } from '../helpers/erp-stock-fixture';
import {
    averageUnitCost, getErpCostAdjustment, getErpStockCostingStatus, getErpStockValue, listErpCostAdjustments, listErpCostedReceipts, listErpCostHolds, listErpStockValues, listErpValueBatches, listErpValueEntries,
} from '@/app-layer/usecases/erp/costing/reads';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstkread', { explicitT1: true });
let c: CostingWorld;
let [w, w2]: StockWarehouse[] = [];
let [lamp, cable, found]: StockItemRecord[] = [];
let bought: Awaited<ReturnType<CostingWorld['received']>>;
let adjustmentIds: { freight: string; down: string; waiting: string };

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy({ costMethod: 'FIFO' });
    [lamp, cable, found] = [await c.stock.item(), await c.stock.item(), await c.stock.item()];
    await prisma.erpItem.update({ where: { id: lamp.id }, data: { itemLabel: 'Desk lamp 100%' } });
    w = await c.warehouse((x) => [{ itemId: found.id, binId: x.a1, quantity: '3' }]);
    w2 = await c.warehouse();
    bought = await c.received(w, lamp.id, '10', '60');
    await c.received(w2, cable.id, '4', '12.50');
    await c.run();
    const freight = await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '10.00', shareBasis: 'VALUE', lines: [{ targetId: bought.lineId }], otherAccount: '6021' });
    await c.sold(w, lamp.id, '4');
    await c.run();
    const pool = await prisma.erpValuePool.findFirstOrThrow({ where: { itemId: cable.id } });
    const down = await c.adjust({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: pool.id, amount: '5.00' }] });
    const hold = await prisma.erpCostHold.findFirstOrThrow({ where: { itemId: found.id, clearedByEntryId: null } });
    const waiting = await c.prepare({ kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', lines: [{ targetId: hold.id, amount: '9.00' }], otherAccount: '101' });
    adjustmentIds = { freight: freight.id, down: down.id, waiting: waiting.id };
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
});

describe('what the stock is worth', () => {
    it('lists each item with its value and unit cost, and totals by warehouse and account', async () => {
        const all = await listErpStockValues(c.owner, c.bookId);
        expect(all.items.map((i) => [i.sku, i.warehouseCode, i.quantity, i.valueMinor, i.writtenDownMinor, i.unitCost]).sort()).toEqual(
            [[lamp.sku, w.code, '6', 36600, 0, '61.000000'], [cable.sku, w2.code, '4', 4500, 500, '11.250000']].sort(),
        );
        expect(all.found).toEqual({ count: 2, valueMinor: '41100', writtenDownMinor: '500' });
        expect(all.totals.map((t) => [t.warehouseCode, t.accountCode, t.items, t.valueMinor]).sort()).toEqual([[w.code, COST_ACCOUNTS.inventoryAccount, 1, '36600'], [w2.code, COST_ACCOUNTS.inventoryAccount, 1, '4500']].sort());
    });

    it('searches as typed, narrows by warehouse, and pages without losing a row', async () => {
        const [percent, wild, one] = [await listErpStockValues(c.owner, c.bookId, { q: '100%' }), await listErpStockValues(c.owner, c.bookId, { q: 'D_sk' }), await listErpStockValues(c.owner, c.bookId, { warehouseId: w2.id })];
        expect([percent.items.map((i) => i.sku), wild.items, one.items.map((i) => i.sku), one.totals.length]).toEqual([[lamp.sku], [], [cable.sku], 1]);
        const first = await listErpStockValues(c.owner, c.bookId, { pageSize: 1 });
        const second = await listErpStockValues(c.owner, c.bookId, { pageSize: 1, cursor: first.nextCursor as string });
        expect([first.found.count, [first.items[0].sku, second.items[0].sku].sort(), second.nextCursor]).toEqual([2, [lamp.sku, cable.sku].sort(), null]);
    });

    it('opens one value with its accounts and the arrivals still in it', async () => {
        const pool = await prisma.erpValuePool.findFirstOrThrow({ where: { itemId: lamp.id } });
        const value = await getErpStockValue(c.owner, c.bookId, pool.id);
        expect([value.costMethod, value.quantity, value.valueMinor, value.layerCount, value.policy?.inventoryAccount]).toEqual(['FIFO', '6', 36600, 1, COST_ACCOUNTS.inventoryAccount]);
        expect(value.layers.map((l) => [l.quantity, l.valueMinor, l.unitCost, l.purchaseOrder?.id])).toEqual([['6', 36600, '61.000000', bought.order.id]]);
        await expect(getErpStockValue(c.owner, c.bookId, 'nobody')).rejects.toThrow('Stock value not found.');
    });

    it('gives no unit cost where there are no goods', () => {
        expect([averageUnitCost(100, BigInt(0)), averageUnitCost(100, BigInt(3_000_000)), averageUnitCost(0, BigInt(1))]).toEqual([null, '0.333333', '0.000000']);
    });
});

describe('the entries and their journals', () => {
    it('names the cause of each change and the journal that carries it, once a run posted it', async () => {
        const { items, nextBefore } = await listErpValueEntries(c.owner, c.bookId);
        expect(nextBefore).toBeNull();
        expect(items.map((e) => [e.effect, e.sku, e.quantityDelta, e.valueDeltaMinor])).toEqual([
            ['WRITE_DOWN', cable.sku, '0', -500], ['ISSUE', lamp.sku, '-4', -24400], ['LANDED_COST', lamp.sku, '0', 1000], ['RECEIPT', cable.sku, '4', 5000], ['RECEIPT', lamp.sku, '10', 60000],
        ]);
        expect(items.map((e) => [e.movement !== null && e.movement.id !== null, e.purchaseOrder?.lineNo ?? null, e.salesOrder?.lineNo ?? null, e.adjustment?.id ?? null, e.journal !== null && e.journal.number !== null])).toEqual([
            [false, null, null, adjustmentIds.down, false], [true, null, 1, null, true], [false, 1, null, adjustmentIds.freight, true], [true, 1, null, null, true], [true, 1, null, null, true],
        ]);
        expect(items[1].lines).toEqual([
            { accountRole: 'INVENTORY', accountCode: COST_ACCOUNTS.inventoryAccount, amountMinor: -24400 }, { accountRole: 'COST_OF_SALES', accountCode: COST_ACCOUNTS.costOfSalesAccount, amountMinor: 24400 },
        ]);
    });

    it('narrows and pages the entries', async () => {
        const receipts = await listErpValueEntries(c.owner, c.bookId, { effect: 'RECEIPT', pageSize: 1 });
        const older = await listErpValueEntries(c.owner, c.bookId, { effect: 'RECEIPT', pageSize: 1, beforeNo: receipts.nextBefore as number });
        expect([receipts.items[0].sku, older.items[0].sku, older.nextBefore]).toEqual([cable.sku, lamp.sku, null]);
        expect(await reasonOf(listErpValueEntries(c.owner, c.bookId, { effect: 'NOPE' as never }))).toBe('ERP_FIELD_INVALID');
    });

    it('lists the journals of value, each balanced', async () => {
        const { items } = await listErpValueBatches(c.owner, c.bookId);
        expect(items.length).toBeGreaterThan(0);
        expect(items.map((b) => [b.batchStatus, b.journal?.number !== null, b.totals.reduce((sum, t) => sum + t.amountMinor, 0)])).toEqual(items.map(() => ['POSTED', true, 0]));
        expect(items.map((b) => b.batchNo)).toEqual([...items.map((b) => b.batchNo)].sort((a, b) => b - a));
    });
});

describe('what a person states', () => {
    it('shows goods waiting for a cost, and that one is already proposed', async () => {
        const { items } = await listErpCostHolds(c.owner, c.bookId);
        expect(items.map((h) => [h.sku, h.holdCode, h.quantity, h.stated, h.proposed?.id, h.canState])).toEqual([[found.sku, 'OPENING_COST', '3', false, adjustmentIds.waiting, false]]);
        expect((await listErpCostHolds(c.owner, c.bookId, { holdCode: 'OTHER_CURRENCY' })).items).toEqual([]);
        expect(await reasonOf(listErpCostHolds(c.owner, c.bookId, { cursor: 'x' }))).toBe('ERP_FIELD_INVALID');
    });

    it('lists what was stated and says what each line is about', async () => {
        const waiting = await listErpCostAdjustments(c.controller, c.bookId, { status: 'PREPARED' });
        expect(waiting.items.map((a) => a.id)).toEqual([adjustmentIds.waiting]);
        const [freight, down, stated] = [await getErpCostAdjustment(c.owner, adjustmentIds.freight), await getErpCostAdjustment(c.owner, adjustmentIds.down), await getErpCostAdjustment(c.owner, adjustmentIds.waiting)];
        expect([freight, down, stated].map((a) => a.lines.map((l) => [l.targetKind, l.amountMinor, l.about?.sku, l.about?.warehouseCode, l.about?.quantity ?? null]))).toEqual([
            [['RECEIPT', 1000, lamp.sku, w.code, '10']], [['POOL', 500, cable.sku, w2.code, null]], [['HOLD', 900, found.sku, w.code, '3']],
        ]);
        expect([freight.lineCount, freight.nextLine]).toEqual([1, null]);
        await expect(getErpCostAdjustment(c.owner, 'nobody')).rejects.toThrow('Cost record not found.');
    });

    it('offers the valued receipts a late cost can be shared over, found by order number', async () => {
        const all = await listErpCostedReceipts(c.owner, c.bookId);
        expect(all.items.map((r) => [r.sku, r.quantity, r.valueMinor])).toEqual([[cable.sku, '4', 5000], [lamp.sku, '10', 60000]]);
        const code = all.items[1].purchaseOrder?.code as string;
        expect((await listErpCostedReceipts(c.owner, c.bookId, { q: code })).items.map((r) => r.movementLineId)).toEqual([bought.lineId]);
    });

    it('says how far the valuation is and what waits', async () => {
        const status = await getErpStockCostingStatus(c.owner, c.bookId);
        expect([status.ready, status.paused, status.can.run, status.warehouses, status.policiesApproved, status.stockMinor, status.onTheWayMinor, status.notBilledMinor]).toEqual([true, false, true, 2, 1, '41100', '0', '65000']);
        expect(status.waiting).toEqual({ movements: 0, days: 1, draftJournals: expect.anything(), undecided: 1, billsDue: 0, holds: [{ code: 'OPENING_COST', count: 1 }] });
        const reader = await getErpStockCostingStatus(c.controller, c.bookId);
        expect(reader.can.approve).toBe(true);
        expect(sofiaToday() >= `${c.month}-01`).toBe(true);
    });
});
