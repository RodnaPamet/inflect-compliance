/**
 * Stock valued end to end (Inflect Business P26.1): what goods cost when they
 * arrive, leave, come back and change value, and that the ledger says the same
 * as the stock. Over the real database, whose guards re-check every figure.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { approveErpCostAdjustment, rejectErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { assignErpItemCostClass, assignErpWarehouseBook, createErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { decideErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { journalTriggerReason, postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { dispatchErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';
import { returnErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcost', { explicitT1: true });
let c: CostingWorld;
let w: StockWarehouse;
let w2: StockWarehouse;
let item: StockItemRecord;
let fifo: string;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
    w = await c.warehouse();
    w2 = await c.warehouse();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
});
beforeEach(async () => { item = await c.stock.item(); });

/** What moved in the ledger while something was done, per account. */
async function moves(act: () => Promise<unknown>): Promise<Record<string, number>> {
    const before = await c.ledger();
    await act();
    const after = await c.ledger();
    return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        .map((k) => [k, (after[k] ?? 0) - (before[k] ?? 0)] as const).filter(([, v]) => v !== 0));
}
const holds = async (itemId: string) =>
    (await prisma.erpCostHold.findMany({ where: { itemId, clearedByEntryId: null }, orderBy: { movementNumber: 'asc' } })).map((h) => ({ id: h.id, code: h.holdCode }));
const pool = (warehouse: StockWarehouse, itemId: string) => prisma.erpValuePool.findFirstOrThrow({ where: { warehouseId: warehouse.id, itemId } });

describe('the release gate', () => {
    it('ten at 60.00, four sent: 240.00 of cost of sales, 360.00 of stock, and the ledger agrees', async () => {
        expect(await moves(async () => {
            await c.received(w, item.id, '10', '60');
            await c.sold(w, item.id, '4');
            const run = await c.run();
            expect(run).toMatchObject({ done: true, movementLines: 2, entries: 2, waiting: 0, waitingJournalId: null });
        })).toEqual({ '304': 36000, '4019': -60000, '7041': 24000 });
        expect(await c.worth(w, item.id)).toBe('6/36000');
        // A second run finds nothing to do and books nothing.
        expect(await moves(async () => { expect(await c.run()).toMatchObject({ entries: 0, batchesPosted: 0 }); })).toEqual({});
    });
});

describe('what goods cost', () => {
    it('blends arrivals into one average and rounds the last one out to nothing', async () => {
        await c.received(w, item.id, '2', '10');
        await c.received(w, item.id, '1', '10.01');
        await c.sold(w, item.id, '1');
        await c.sold(w, item.id, '1');
        await c.sold(w, item.id, '1');
        await c.run();
        expect(await c.effects(item.id)).toEqual(['RECEIPT 2 2000', 'RECEIPT 1 1001', 'ISSUE -1 -1000', 'ISSUE -1 -1001', 'ISSUE -1 -1000']);
        expect(await c.worth(w, item.id)).toBe('0/0');
    });

    it('takes a return back at what it left at, not at today\'s average', async () => {
        await c.received(w, item.id, '10', '60');
        const { order, movementId } = await c.sold(w, item.id, '4');
        await c.received(w, item.id, '6', '90');
        await recordErpDeliveryOutcome(c.clerk, order.id, { movementId, outcome: 'DELIVERED', commandId: stockCommand() });
        await returnErpSalesOrder(c.clerk, order.id, { lines: [{ lineId: order.lines[0].id, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        await c.run();
        expect((await c.effects(item.id)).pop()).toBe('CUSTOMER_RETURN 1 6000');
        expect(await c.worth(w, item.id)).toBe('13/96000');
    });

    it('sends goods back to the supplier at what the order said, the rest of the value staying', async () => {
        const { order } = await c.received(w, item.id, '10', '60');
        expect(await moves(async () => {
            await c.run();
            await c.sendBack(order, w.a1, '3');
            await c.run();
        })).toEqual({ '304': 42000, '4019': -42000 });
    });

    it('undoes a dispatch at exactly what it took', async () => {
        await c.received(w, item.id, '3', '10');
        const { movementId } = await c.sold(w, item.id, '1');
        await c.received(w, item.id, '1', '50');
        await c.run();
        expect(await moves(async () => { await c.undo(movementId); await c.run(); })).toEqual({ '304': 1000, '7041': -1000 });
        expect(await c.worth(w, item.id)).toBe('4/8000');
    });

    it('carries value between warehouses with the goods, through what is on its way', async () => {
        await c.received(w, item.id, '10', '60');
        const { transfer } = await c.moved(w, w2, item.id, '4', '1');
        await c.run();
        expect([await c.worth(w, item.id), await c.worth(w2, item.id)]).toEqual(['6/36000', '1/6000']);
        // Three are on the way: a value may not be changed around them.
        const p = await pool(w, item.id);
        const down = await c.prepare({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: p.id, amount: '1' }] });
        expect(await reasonOf(approveErpCostAdjustment(c.controller, down.id, { expectedVersion: down.version, contentHash: down.contentHash }))).toBe('ERP_COST_NOT_CURRENT');
        await c.arrived(transfer.id, transfer.lines[0].id, w2, '3');
        expect(await moves(() => c.run())).toEqual({});
        expect(await c.worth(w2, item.id)).toBe('4/24000');
    });

    it('sells the oldest goods first where the policy says so, which costs less when prices rise', async () => {
        const cls = await fifoClass();
        await assignTo(cls, item.id);
        const other = await c.stock.item();
        for (const i of [item, other]) {
            await c.received(w, i.id, '10', '60');
            await c.received(w, i.id, '10', '90');
            await c.sold(w, i.id, '4');
        }
        await c.run();
        expect([(await c.effects(item.id)).pop(), (await c.effects(other.id)).pop()]).toEqual(['ISSUE -4 -24000', 'ISSUE -4 -30000']);
        expect([await c.worth(w, item.id), await c.worth(w, other.id)]).toEqual(['16/126000', '16/120000']);
    });
});

async function fifoClass(): Promise<string> {
    if (fifo) return fifo;
    const cls = await createErpCostClass(c.owner, { code: 'FIFO', label: 'Oldest first' });
    fifo = cls.id;
    await c.policy({ costClassId: fifo, costMethod: 'FIFO' });
    return fifo;
}
async function assignTo(classId: string, itemId: string): Promise<void> {
    await assignErpItemCostClass(c.owner, classId, { itemIds: [itemId] });
}

describe('goods whose cost is not known', () => {
    it('waits for the opening cost, then values what happened since, in order', async () => {
        const opened = await c.warehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        await c.sold(opened, item.id, '4');
        const run = await c.run();
        expect(run.waiting).toBeGreaterThan(0);
        expect((await holds(item.id)).map((h) => h.code)).toEqual(['OPENING_COST', 'BEHIND']);
        const [opening] = await holds(item.id);
        await c.adjust({ kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', otherAccount: '101', lines: [{ targetId: opening.id, amount: '600.00' }] });
        expect(await moves(() => c.run())).toEqual({ '101': -60000, '304': 36000, '7041': 24000 });
        expect(await holds(item.id)).toEqual([]);
        expect(await c.worth(opened, item.id)).toBe('6/36000');
    });

    it('refuses to state the cost of the same goods twice', async () => {
        const opened = await c.warehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '2' }]);
        expect(opened.id).toBeTruthy();
        const [opening] = await holds(item.id);
        const ask = { kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', otherAccount: '101', lines: [{ targetId: opening.id, amount: '20' }] } as const;
        const second = await c.prepare(ask);
        await c.adjust(ask);
        expect(await reasonOf(approveErpCostAdjustment(c.controller, second.id, { expectedVersion: second.version, contentHash: second.contentHash }))).toBe('ERP_COST_STATED');
        await rejectErpCostAdjustment(c.owner, second.id, { expectedVersion: second.version, closedCode: 'NO_LONGER_NEEDED' });
        await c.run();
        expect(await c.worth(opened, item.id)).toBe('2/2000');
    });
});

describe('costs that come later', () => {
    it('gives late freight to what is still held, and the sold part to cost of sales', async () => {
        const { lineId } = await c.received(w, item.id, '10', '60');
        await c.sold(w, item.id, '4');
        await c.run();
        expect(await moves(async () => {
            await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '50.00', shareBasis: 'VALUE', otherAccount: '6021', lines: [{ targetId: lineId }] });
            await c.run();
        })).toEqual({ '304': 3000, '6021': -5000, '7041': 2000 });
        expect(await c.worth(w, item.id)).toBe('6/39000');
    });

    it('puts late freight on the receipt it came with where the oldest goods go first', async () => {
        await assignTo(await fifoClass(), item.id);
        const { lineId } = await c.received(w, item.id, '10', '60');
        await c.received(w, item.id, '10', '90');
        await c.sold(w, item.id, '4');
        await c.run();
        await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '50.00', shareBasis: 'QUANTITY', otherAccount: '6021', lines: [{ targetId: lineId }] });
        await c.sold(w, item.id, '6');
        await c.run();
        // The six left of the first ten carried 30.00 of it; the second ten carry none.
        expect((await c.effects(item.id)).pop()).toBe('ISSUE -6 -39000');
        expect(await c.worth(w, item.id)).toBe('10/90000');
    });

    it('takes a bill back out when its journal is reversed', async () => {
        const { order } = await c.received(w, item.id, '10', '60');
        const bill = await c.bill(65000);
        await decide(await c.matchBill(bill.id, order, 10, 0, 6500));
        await c.postBill(bill.id);
        await c.run();
        expect(await c.worth(w, item.id)).toBe('10/65000');
        const { journalId } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id }, select: { journalId: true } });
        const reversal = await reverseErpJournal(c.clerk, journalId as string, { commandId: stockCommand(), entryDate: sofiaToday() });
        await postErpJournal(c.controller, reversal.id, { expectedVersion: reversal.version });
        expect(await moves(() => c.run())).toEqual({ '304': -5000, '4019': -60000, '602': 65000 });
        expect(await c.worth(w, item.id)).toBe('10/60000');
    });

    it.each(['the bill first', 'the goods first'])('leaves nothing behind when a bill and its receipt are both taken back, %s', async (first) => {
        const left = await moves(async () => {
            const { order, movementId } = await c.received(w, item.id, '10', '60');
            const bill = await c.bill(65000);
            await decide(await c.matchBill(bill.id, order, 10, 0, 6500));
            await c.postBill(bill.id);
            await c.run();
            expect(await c.worth(w, item.id)).toBe('10/65000');
            const takeBill = async () => {
                const { journalId } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id }, select: { journalId: true } });
                const reversal = await reverseErpJournal(c.clerk, journalId as string, { commandId: stockCommand(), entryDate: sofiaToday() });
                await postErpJournal(c.controller, reversal.id, { expectedVersion: reversal.version });
            };
            const steps = [takeBill, () => c.undo(movementId)];
            // The run after each step is the point: the second one met a receipt with nothing left of it.
            for (const step of first === 'the bill first' ? steps : steps.reverse()) {
                await step();
                await c.run();
            }
        });
        expect(await c.worth(w, item.id)).toBe('0/0');
        expect(left).toEqual({});
    });

    it('clears a bill against what was received and spreads a price that differs', async () => {
        const { order } = await c.received(w, item.id, '10', '60');
        await c.sold(w, item.id, '4');
        await c.run();
        const bill = await c.bill(65000);
        const match = await c.matchBill(bill.id, order, 10, 0, 6500);
        await decide(match);
        await c.postBill(bill.id);
        expect(await moves(() => c.run())).toEqual({ '304': 3000, '4019': 60000, '602': -65000, '7041': 2000 });
        expect(await c.worth(w, item.id)).toBe('6/39000');
    });

    it('writes stock down, and back up only as far', async () => {
        await c.received(w, item.id, '10', '60');
        await c.run();
        const p = await pool(w, item.id);
        expect(await moves(async () => {
            await c.adjust({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: p.id, amount: '100' }] });
            await c.run();
        })).toEqual({ '304': -10000, '6081': 10000 });
        expect(await reasonOf(c.prepare({ kind: 'WRITE_UP', causeCode: 'PRICE_RECOVERED', lines: [{ targetId: p.id, amount: '100.01' }] }))).toBe('ERP_COST_WRITE_UP_TOO_MUCH');
        await c.adjust({ kind: 'WRITE_UP', causeCode: 'PRICE_RECOVERED', lines: [{ targetId: p.id, amount: '40' }] });
        await c.run();
        expect(await c.worth(w, item.id)).toBe('10/54000');
    });

    it('settles what no bill will ever come for', async () => {
        const { order } = await c.received(w, item.id, '1', '60');
        await c.run();
        const lineId = order.lines[0].id;
        expect(await reasonOf(c.prepare({ kind: 'SETTLEMENT', causeCode: 'NEVER_BILLED', otherAccount: '709', lines: [{ targetId: lineId, amount: '60.01' }] }))).toBe('ERP_COST_SETTLE_TOO_MUCH');
        expect(await moves(async () => {
            await c.adjust({ kind: 'SETTLEMENT', causeCode: 'NEVER_BILLED', otherAccount: '709', lines: [{ targetId: lineId, amount: '60' }] });
            await c.run();
        })).toEqual({ '4019': 6000, '709': -6000 });
        expect(await c.worth(w, item.id)).toBe('1/6000');
    });
});

async function decide(match: { id: string; version: number; state: string }): Promise<void> {
    if (match.state === 'MATCHED') return;
    await decideErpBillMatch(c.controller, match.id, { expectedVersion: match.version, decision: 'ACCEPT', reviewCode: 'PRICE_AGREED' });
}

describe('who decides', () => {
    it('refuses the person who prepared it, and replays a command once', async () => {
        await c.received(w, item.id, '1', '60');
        await c.run();
        const p = await pool(w, item.id);
        const ask = { kind: 'WRITE_DOWN', causeCode: 'DAMAGED', commandId: stockCommand(), day: sofiaToday(), lines: [{ targetId: p.id, amount: '1' }] } as const;
        const first = await c.prepare(ask);
        expect(await c.prepare(ask)).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(c.prepare({ ...ask, lines: [{ targetId: p.id, amount: '2' }] }))).toBe('ERP_COMMAND_REUSED');
        const decision = { expectedVersion: first.version, contentHash: first.contentHash };
        expect(await reasonOf(approveErpCostAdjustment(c.owner, first.id, decision))).toBe('ERP_COST_SELF_APPROVAL');
        expect(await reasonOf(approveErpCostAdjustment(c.controller, first.id, { ...decision, contentHash: 'f'.repeat(64) }))).toBe('ERP_CONTENT_CHANGED');
        await approveErpCostAdjustment(c.controller, first.id, decision);
        expect(await approveErpCostAdjustment(c.controller, first.id, decision)).toMatchObject({ replayed: true });
        expect(await c.effects(item.id)).toEqual(['RECEIPT 1 6000', 'WRITE_DOWN 0 -100']);
    });

    it('shows and runs nothing of it to another company\'s workspace', async () => {
        const stranger = await world.ctxOf(world.T2, 'owner2');
        expect(await reasonOf(runErpStockCosting(stranger, c.bookId))).toBe('status-404');
    });
});

describe('what cannot be changed around it', () => {
    /** The database's own reason for refusing a write. */
    const refusal = async (write: Promise<unknown>) => write.then(() => 'written', (e: Error) => journalTriggerReason(e) ?? e.message);

    it('keeps a value entry, a pool and a posted batch as they were written', async () => {
        await c.received(w, item.id, '2', '10');
        await c.run();
        const entry = await prisma.erpValueEntry.findFirstOrThrow({ where: { itemId: item.id } });
        const p = await pool(w, item.id);
        expect(await refusal(prisma.erpValueEntry.update({ where: { id: entry.id }, data: { valueDeltaMinor: 1 } }))).toMatch(/^ERP_COST_/);
        expect(await refusal(prisma.erpValuePool.update({ where: { id: p.id }, data: { valueMinor: 1 } }))).toBe('ERP_COST_DERIVED');
        expect(await refusal(prisma.erpValueBatch.update({ where: { id: entry.batchId as string }, data: { attempt: 2 } }))).toBe('ERP_COST_FIXED');
    });

    it('keeps what stock posted out of a reversal', async () => {
        await c.received(w, item.id, '1', '10');
        await c.run();
        const batch = await prisma.erpValueBatch.findFirstOrThrow({ where: { bookId: c.bookId, journalId: { not: null } }, orderBy: { batchNo: 'desc' } });
        expect(await reasonOf(reverseErpJournal(c.clerk, batch.journalId as string, { commandId: stockCommand(), entryDate: sofiaToday() }))).toBe('ERP_JOURNAL_KEPT_BY_STOCK');
    });

    it('changes how goods are costed from the day the new policy starts', async () => {
        const cls = await createErpCostClass(c.owner, { code: 'SWITCH', label: 'Changes' });
        await c.policy({ costClassId: cls.id, costMethod: 'FIFO' });
        await assignTo(cls.id, item.id);
        await c.received(w, item.id, '1', '10');
        await c.received(w, item.id, '1', '20');
        await c.run();
        expect(await reasonOf(c.policy({ costClassId: cls.id, effectiveFrom: sofiaToday() }))).toBe('ERP_COST_POLICY_TOO_EARLY');
        // Yesterday's goods, as they would be tomorrow.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`UPDATE "ErpValuePool" SET "lastEntryDay" = "lastEntryDay" - 1 WHERE "itemId" = ${item.id}`;
        });
        await c.policy({ costClassId: cls.id, effectiveFrom: sofiaToday() });
        await c.sold(w, item.id, '1');
        await c.run();
        expect((await c.effects(item.id)).slice(2)).toEqual(['METHOD_CHANGE 0 0', 'ISSUE -1 -1500']);
        expect(await prisma.erpCostLayer.count({ where: { poolId: (await pool(w, item.id)).id, quantity: { gt: 0 } } })).toBe(0);
    });

    it('takes goods from the general policy to their class\'s, also when the general one was written later', async () => {
        const cls = await createErpCostClass(c.owner, { code: 'OWNWAY', label: 'Own way' });
        await assignTo(cls.id, item.id);
        await c.received(w, item.id, '2', '10');
        await c.run();
        const general = (await pool(w, item.id)).policyId;
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`UPDATE "ErpValuePool" SET "lastEntryDay" = "lastEntryDay" - 1 WHERE "itemId" = ${item.id}`;
        });
        await c.policy({ costClassId: cls.id, costMethod: 'FIFO', effectiveFrom: sofiaToday() });
        // As if the class's policy had been written first and approved last.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRaw`UPDATE "ErpCostPolicy" SET "revision" = "revision" + 1000 WHERE "id" = ${general}`;
        });
        await c.sold(w, item.id, '1');
        await c.run();
        expect((await c.effects(item.id)).slice(1)).toEqual(['METHOD_CHANGE 0 0', 'ISSUE -1 -1000']);
        expect((await pool(w, item.id)).costMethod).toBe('FIFO');
    });

    it('sends nothing between the warehouses of two companies', async () => {
        const second = await createErpBook(c.clerk, { code: 'SECOND', entityLabel: 'Second Ltd', taxpayerId: '831641791', openingPeriod: c.month });
        const theirs = await c.stock.erpWarehouse();
        await assignErpWarehouseBook(c.owner, second.id, { warehouseId: theirs.id });
        await c.received(w, item.id, '1', '10');
        expect(await reasonOf(dispatchErpStockTransfer(c.clerk, { fromWarehouseId: w.id, toWarehouseId: theirs.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() }))).toBe('ERP_TRANSFER_BETWEEN_COMPANIES');
    });
});

it('ends with the stock account worth what the pools are worth', async () => {
    await c.run();
    const pools = await prisma.erpValuePool.aggregate({ where: { bookId: c.bookId }, _sum: { valueMinor: true } });
    expect((await c.ledger())['304']).toBe(pools._sum.valueMinor);
    expect(await prisma.erpValueEntry.count({ where: { bookId: c.bookId, batchId: null } })).toBe(0);
});
