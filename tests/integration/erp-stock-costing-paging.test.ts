/**
 * Reading stock value a page at a time, and a valuation that stops part way
 * (Inflect Business P26): every list gives each row once however small its
 * pages are, and a run cut short is finished by the next one, never repeated.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import type { StockItemRecord, StockWarehouse } from '../helpers/erp-stock-fixture';
import {
    getErpCostAdjustment, getErpStockCostingStatus, getErpStockValue, listErpCostAdjustments, listErpCostedReceipts, listErpCostHolds, listErpStockValues, listErpValueBatches, listErpValueEntries,
} from '@/app-layer/usecases/erp/costing/reads';
import { getErpStockReconciliation, listErpGoodsNotBilled } from '@/app-layer/usecases/erp/costing/reconciliation';
import { listErpStockExports } from '@/app-layer/usecases/erp/costing/exports';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcostpage', { explicitT1: true });
let c: CostingWorld;
let [w, w2]: StockWarehouse[] = [];
let [lamp, cable, found, spare]: StockItemRecord[] = [];
let freightId: string;

/** Every row of a list read one at a time, by the key each page hands on. */
async function walk<T, K>(read: (next: K | undefined) => Promise<{ items: readonly T[]; next: K | null }>): Promise<T[]> {
    const rows: T[] = [];
    let next: K | undefined;
    for (let page = 0; page < 50; page += 1) {
        const got = await read(next);
        expect(got.items.length).toBeLessThanOrEqual(1);
        rows.push(...got.items);
        if (got.next === null) return rows;
        next = got.next;
    }
    throw new Error('The list never ended.');
}
const batches = () => prisma.erpValueBatch.findMany({ where: { tenantId: world.T1, bookId: c.bookId }, orderBy: { batchNo: 'asc' } });
const postings = () => prisma.erpJournal.count({ where: { tenantId: world.T1, bookId: c.bookId, status: 'POSTED' } });
/** Put rows as a stopped process would have left them. */
const asLeft = (sql: string, ...values: unknown[]) => prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    await tx.$executeRawUnsafe(sql, ...values);
});

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
});

describe('a company that values no stock yet', () => {
    it('reads as empty everywhere, and has nothing to run', async () => {
        const status = await getErpStockCostingStatus(c.owner, c.bookId);
        expect([status.ready, status.warehouses, status.throughMovementNumber, status.lastEntryNo, status.stockMinor]).toEqual([false, 0, null, 0, '0']);
        for (const list of [listErpStockValues, listErpValueEntries, listErpValueBatches, listErpCostHolds, listErpCostAdjustments, listErpCostedReceipts, listErpGoodsNotBilled, listErpStockExports]) {
            expect((await (list as (ctx: typeof c.owner, bookId: string) => Promise<Record<string, unknown>>)(c.owner, c.bookId))[list === listErpGoodsNotBilled ? 'lines' : 'items']).toEqual([]);
        }
        expect(await reasonOf(runErpStockCosting(c.owner, c.bookId))).toBe('ERP_COST_NOT_SET_UP');
    });
});

describe('a run that runs out of time', () => {
    it('says it is not finished, and the next runs finish it without repeating anything', async () => {
        await c.policy();
        [lamp, cable, found, spare] = [await c.stock.item(), await c.stock.item(), await c.stock.item(), await c.stock.item()];
        w = await c.warehouse((x) => [{ itemId: found.id, binId: x.a1, quantity: '3' }]);
        w2 = await c.warehouse((x) => [{ itemId: spare.id, binId: x.a1, quantity: '2' }]);
        const first = await c.received(w, lamp.id, '10', '60');
        const second = await c.received(w2, cable.id, '4', '12.50');

        const short = await runErpStockCosting(c.owner, c.bookId, { budgetMs: 0 });
        expect([short.done, short.entries, short.waiting]).toEqual([false, 2, 2]);
        const rest = await runErpStockCosting(c.owner, c.bookId, { budgetMs: 0 });
        expect([rest.movementLines, rest.entries]).toEqual([0, 0]);
        await c.run();
        expect(await prisma.erpValueEntry.count({ where: { bookId: c.bookId } })).toBe(2);
        expect((await batches()).every((b) => b.batchStatus === 'POSTED')).toBe(true);

        freightId = (await c.adjust({
            kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '10.00', shareBasis: 'VALUE', lines: [{ targetId: first.lineId }, { targetId: second.lineId }], otherAccount: '6021',
        })).id;
        await c.sold(w, lamp.id, '4');
        const holds = await prisma.erpCostHold.findMany({ where: { bookId: c.bookId, clearedByEntryId: null }, orderBy: { id: 'asc' } });
        for (const hold of holds) await c.prepare({ kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', lines: [{ targetId: hold.id, amount: '9.00' }], otherAccount: '101' });
    });

    it('takes up a day whose journal was posted before the run could say so', async () => {
        await c.run();
        const [before, all] = [await postings(), await batches()];
        const last = all[all.length - 1];
        await asLeft(`UPDATE "ErpValueBatch" SET "batchStatus" = 'PREPARED', "journalId" = NULL, "postedAt" = NULL WHERE "id" = $1`, last.id);
        expect((await listErpValueBatches(c.owner, c.bookId, { pageSize: 1 })).items[0]).toMatchObject({ batchStatus: 'PREPARED', journal: null });
        await c.run();
        expect((await batches()).find((b) => b.id === last.id)).toMatchObject({ batchStatus: 'POSTED', journalId: last.journalId, attempt: last.attempt });
        expect(await postings()).toBe(before);
    });

    it('waits for a journal that is still a draft, and posts anew once that draft was discarded', async () => {
        const last = (await batches()).pop();
        if (!last) throw new Error('No batch.');
        const reopen = async (status: string) => {
            await asLeft(`UPDATE "ErpValueBatch" SET "batchStatus" = 'PREPARED', "journalId" = NULL, "postedAt" = NULL WHERE "id" = $1`, last.id);
            await asLeft(`UPDATE "ErpJournal" SET "status" = $2::"ErpJournalStatus", "number" = NULL, "postedAt" = NULL, "discardedAt" = CASE WHEN $2 = 'DISCARDED' THEN now() END WHERE "id" = $1`, last.journalId, status);
        };
        await reopen('DRAFT');
        const waiting = await runErpStockCosting(c.owner, c.bookId);
        expect([waiting.done, waiting.waitingJournalId]).toEqual([false, last.journalId]);
        await reopen('DISCARDED');
        await c.run();
        const anew = (await batches()).find((b) => b.id === last.id);
        expect(anew).toMatchObject({ batchStatus: 'POSTED', attempt: last.attempt + 1 });
        expect(anew?.journalId).not.toBe(last.journalId);
    });
});

describe('a page at a time', () => {
    // The warehouse comes into the book today, so what waits is in today's month: on a first of the month that is not `c.month`.
    const thisMonth = sofiaToday().slice(0, 7);

    it('gives every value, entry, journal, hold, stated cost and receipt once', async () => {
        const values = await walk((cursor?: string) => listErpStockValues(c.owner, c.bookId, { cursor, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextCursor })));
        expect(values.map((v) => v.sku).sort()).toEqual([lamp.sku, cable.sku].sort());
        const entries = await walk((beforeNo?: number) => listErpValueEntries(c.owner, c.bookId, { beforeNo, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextBefore })));
        expect(entries.map((e) => e.id)).toEqual((await listErpValueEntries(c.owner, c.bookId)).items.map((e) => e.id));
        expect(entries.length).toBe(5);
        const days = await walk((beforeNo?: number) => listErpValueBatches(c.owner, c.bookId, { beforeNo, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextBefore })));
        expect(days.map((d) => d.id)).toEqual((await batches()).map((b) => b.id).reverse());
        const holds = await walk((cursor?: string) => listErpCostHolds(c.owner, c.bookId, { cursor, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextCursor })));
        expect(holds.map((h) => h.sku).sort()).toEqual([found.sku, spare.sku].sort());
        const stated = await walk((beforeNo?: number) => listErpCostAdjustments(c.owner, c.bookId, { beforeNo, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextBefore })));
        expect(stated.map((a) => a.adjustmentNo)).toEqual([3, 2, 1]);
        const lines = await walk((afterLine?: number) => getErpCostAdjustment(c.owner, freightId, { afterLine, pageSize: 1 }).then((r) => ({ items: r.lines, next: r.nextLine })));
        expect(lines.map((l) => [l.lineNo, l.about?.sku])).toEqual([[1, lamp.sku], [2, cable.sku]]);
        const receipts = await walk((beforeNo?: number) => listErpCostedReceipts(c.owner, c.bookId, { beforeNo, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextBefore })));
        expect(receipts.map((r) => r.sku).sort()).toEqual([lamp.sku, cable.sku].sort());
        const unbilled = await walk((cursor?: string) => listErpGoodsNotBilled(c.owner, c.bookId, { cursor, pageSize: 1 }).then((r) => ({ items: r.lines, next: r.nextCursor })));
        expect(unbilled.map((r) => r.sku).sort()).toEqual([lamp.sku, cable.sku].sort());
        const apart = await walk((cursor?: string) => getErpStockReconciliation(c.owner, c.bookId, { periodCode: thisMonth, cursor, pageSize: 1 }).then((r) => ({ items: r.items, next: r.nextCursor })));
        expect(apart.map((d) => d.sku).sort()).toEqual([found.sku, spare.sku].sort());
    });

    it('narrows by warehouse, method, value, day and kind', async () => {
        const mine = (await listErpStockValues(c.owner, c.bookId, { warehouseId: w.id, costMethod: 'WEIGHTED_AVERAGE', includeEmpty: true })).items;
        expect(mine.map((v) => v.sku)).toEqual([lamp.sku]);
        expect((await listErpStockValues(c.owner, c.bookId, { costMethod: 'FIFO' })).items).toEqual([]);
        expect((await listErpValueEntries(c.owner, c.bookId, { poolId: mine[0].id, warehouseId: w.id })).items.map((e) => e.effect)).toEqual(['ISSUE', 'LANDED_COST', 'RECEIPT']);
        const [day] = await batches();
        expect((await listErpValueEntries(c.owner, c.bookId, { batchId: day.id })).items).toHaveLength(day.entryCount);
        expect((await listErpCostHolds(c.owner, c.bookId, { warehouseId: w2.id, holdCode: 'OPENING_COST' })).items.map((h) => h.sku)).toEqual([spare.sku]);
        expect((await listErpCostedReceipts(c.owner, c.bookId, { warehouseId: w2.id })).items.map((r) => r.sku)).toEqual([cable.sku]);
        expect((await listErpGoodsNotBilled(c.owner, c.bookId, { asOf: sofiaToday() })).lines).toHaveLength(2);
        expect((await getErpStockReconciliation(c.owner, c.bookId, { periodCode: thisMonth, warehouseId: w.id })).items.map((d) => d.sku)).toEqual([found.sku]);
    });

    it('refuses a page or a record that is not one', async () => {
        const [long, by, book] = ['x'.repeat(65), c.owner, c.bookId];
        const bad = [
            listErpStockValues(by, book, { cursor: long }), listErpValueEntries(by, book, { beforeNo: 0 }), listErpValueBatches(by, book, { beforeNo: 1.5 }), listErpCostAdjustments(by, book, { beforeNo: 3_000_000_000 }),
            listErpCostHolds(by, book, { holdCode: 'NOPE' as never }), listErpCostHolds(by, book, { cursor: 'x:1:a' }), listErpCostHolds(by, book, { cursor: '1:x:a' }), listErpCostHolds(by, book, { cursor: '1:1:' }),
            listErpGoodsNotBilled(by, book, { cursor: '' }), getErpStockReconciliation(by, book, { periodCode: c.month, cursor: 'x' }), getErpStockReconciliation(by, book, { periodCode: c.month, cursor: `a:${long}` }),
        ];
        expect(await Promise.all(bad.map(reasonOf))).toEqual(bad.map(() => 'ERP_FIELD_INVALID'));
        for (const id of [long, 'nobody']) {
            await expect(getErpStockReconciliation(by, book, { periodCode: c.month, warehouseId: id })).rejects.toThrow('Warehouse not found.');
            await expect(getErpStockValue(by, book, id)).rejects.toThrow('Stock value not found.');
            await expect(getErpCostAdjustment(by, id)).rejects.toThrow('Cost record not found.');
        }
        await expect(listErpStockValues(by, book, { warehouseId: long })).rejects.toThrow('Warehouse not found.');
    });
});
