/**
 * Valuing stock, stopped between its steps (Inflect Business P26.1): a run may
 * end anywhere, and the next one finishes what was started once, never twice.
 * Each case calls a step by itself, as a run that died after it would leave it.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import type { StockItemRecord, StockWarehouse } from '../helpers/erp-stock-fixture';
import { countUnposted, finishOpenBatch, openNextBatch } from '@/app-layer/usecases/erp/costing/batches';
import { loadCostingFacts, readNextStockLines, storeValuing } from '@/app-layer/usecases/erp/costing/facts';
import { lockCostingBook, runCostingTx } from '@/app-layer/usecases/erp/costing/support';
import { StockValuing } from '@/lib/erp/costing/run';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcoststeps', { explicitT1: true });
let c: CostingWorld;
let w: StockWarehouse;
let item: StockItemRecord;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
    w = await c.warehouse();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
});
beforeEach(async () => { item = await c.stock.item(); });

/** Value the next movements and store them, without moving the mark a run keeps: `mark` says whether it got that far. */
const step = (mark: boolean) => runCostingTx(c.owner, async (db) => {
    const book = await lockCostingBook(db, c.owner, c.bookId);
    const { throughMovementNumber } = await db.erpCostingState.findFirstOrThrow({ where: { bookId: c.bookId } });
    const page = await readNextStockLines(db, c.owner.tenantId, book, throughMovementNumber, { movements: 100, lines: 100 });
    const valuing = new StockValuing(await loadCostingFacts(db, c.owner.tenantId, book, { lines: page.lines }));
    valuing.valueFresh(page.lines);
    await storeValuing(db, c.owner.tenantId, c.bookId, valuing);
    if (!mark) throw new Error('stopped');
    await db.erpCostingState.updateMany({ where: { bookId: c.bookId }, data: { throughMovementNumber: page.through } });
    return valuing.entries.length;
});

describe('a run that stopped part way', () => {
    it('leaves nothing behind when it dies inside a step, and the next run values the goods once', async () => {
        await c.received(w, item.id, '10', '60');
        await expect(step(false)).rejects.toThrow('stopped');
        expect(await c.worth(w, item.id)).toBe('none');
        await c.run();
        expect(await c.effects(item.id)).toHaveLength(1);
        expect(await c.worth(w, item.id)).toMatch(/^10(\.0+)?\/60000$/);
    });

    it('posts what an earlier run valued, once, when that run died before posting', async () => {
        const before = await c.ledger();
        await c.received(w, item.id, '10', '60');
        expect(await step(true)).toBe(1);
        expect(await prisma.$transaction((tx) => countUnposted(tx, c.owner.tenantId, c.bookId))).toBe(1);
        expect((await c.ledger())['304'] ?? 0).toBe(before['304'] ?? 0);
        await c.run();
        expect((await c.ledger())['304']).toBe((before['304'] ?? 0) + 60_000);
        expect(await prisma.$transaction((tx) => countUnposted(tx, c.owner.tenantId, c.bookId))).toBe(0);
    });

    it('finishes the batch that was open, under its own number, and asks for no second journal', async () => {
        await c.received(w, item.id, '10', '60');
        await step(true);
        expect(await openNextBatch(c.owner, c.bookId)).toBe(true);
        const open = await prisma.erpValueBatch.findFirstOrThrow({ where: { bookId: c.bookId, batchStatus: 'PREPARED' } });
        // Two finish it at the same moment.
        const ends = await Promise.all([finishOpenBatch(c.owner, c.bookId), finishOpenBatch(c.owner, c.bookId)]);
        expect(ends.map((e) => e.state).filter((s) => s === 'WAITING')).toEqual([]);
        const posted = await prisma.erpValueBatch.findUniqueOrThrow({ where: { id: open.id } });
        expect(posted).toMatchObject({ batchNo: open.batchNo, batchStatus: 'POSTED', attempt: open.attempt });
        expect(await prisma.erpSourceEvent.count({ where: { bookId: c.bookId, sourceId: open.id } })).toBe(1);
        expect(await finishOpenBatch(c.owner, c.bookId)).toEqual({ state: 'NONE' });
        expect(await openNextBatch(c.owner, c.bookId)).toBe(false);
    });

    it('refuses a book that is not this workspace\'s', async () => {
        expect(await reasonOf(openNextBatch(c.owner, 'nosuchbook'))).toBeDefined();
        expect(await prisma.erpValueBatch.count({ where: { bookId: 'nosuchbook' } })).toBe(0);
    });
});
