/**
 * P27.2 — THE STOCK OF A PARALLEL MONTH (Inflect Business), against the real
 * database. Ten pieces are bought at 60.00 and four are sent, so by hand 360.00
 * is in stock and 600.00 is received and not billed yet. While a movement has no
 * value ERP answers what it waits for, never the figure it had before.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { COST_ACCOUNTS, costingWorld, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { getErpParallelRun, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => ({ ...jest.requireActual('@/lib/storage/av-scan'), scanBuffer: async () => ({ status: 'CLEAN' as const }) }));
jest.setTimeout(300_000);

const REAL_TIMERS = [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
] as const;
const MAY = '2026-05';
const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcutstk', { explicitT1: true });
let c: CostingWorld;
let w: StockWarehouse;
let item: StockItemRecord;
let runId = '';

const IN_STOCK = { [COST_ACCOUNTS.inventoryAccount]: '360.00', [COST_ACCOUNTS.receivedAccount]: '-600.00' };
const check = (figures: Record<string, string>) =>
    recordErpParallelCheck(c.owner, runId, { checkKind: 'STOCK', former: Object.entries(figures).map(([lineCode, figure]) => ({ lineCode, figure })), evidenceReference: 'FORMER-STOCK' });
const refusal = (p: Promise<unknown>) => p.then(() => 'accepted' as const, (e: { details?: Record<string, unknown> }) => e.details);

beforeAll(async () => {
    jest.useFakeTimers({ now: new Date('2026-05-20T10:00:00Z'), advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    await world.setUp();
    await prisma.erpRehearsalWorkspace.create({ data: { tenantId: world.T1, markedByUserId: world.user.owner } });
    c = await costingWorld(prisma, world);
    await c.policy();
    runId = (await openErpParallelRun(c.owner, { bookId: c.bookId, periodCode: MAY, formerSystemLabel: 'Former store', commandId: stockCommand() })).id;
});
afterAll(async () => {
    jest.useRealTimers();
    const mine = { where: { tenantId: { in: world.tenants } } };
    await prisma.erpParallelVariance.deleteMany(mine);
    await prisma.erpParallelCheck.deleteMany(mine);
    await prisma.erpParallelRun.deleteMany(mine);
    await prisma.erpRehearsalWorkspace.deleteMany(mine);
    await c?.tearDown();
    await prisma.$disconnect();
});

describe('the stock of a parallel month', () => {
    it('is asked for once the book has a warehouse', async () => {
        expect((await getErpParallelRun(c.owner, runId)).scope).not.toContain('STOCK');
        expect(await refusal(check(IN_STOCK))).toMatchObject({ reason: 'ERP_PARALLEL_NOT_IN_SCOPE' });
        w = await c.warehouse();
        item = await c.stock.item();
        expect((await getErpParallelRun(c.owner, runId)).scope).toContain('STOCK');
    });

    it('waits while a movement has no value', async () => {
        await c.received(w, item.id, '10', '60');
        await c.sold(w, item.id, '4');
        expect(await refusal(check(IN_STOCK))).toMatchObject({ reason: 'ERP_PARALLEL_ERP_NOT_READY', waits: 'STOCK_NOT_COSTED' });
        await c.run();
        expect(await prisma.erpParallelCheck.count({ where: { tenantId: world.T1 } })).toBe(0);
    });

    it('matches the value worked out by hand, account by account', async () => {
        expect(await check(IN_STOCK)).toMatchObject({ checkResult: 'MATCHES', revision: 1, linesCompared: 2, variances: [] });
    });

    it('names an account only one side has, and a value that is off', async () => {
        const found = await check({ [COST_ACCOUNTS.inventoryAccount]: '359.99', 305: '12.00' });
        expect(found).toMatchObject({ checkResult: 'DIFFERS', revision: 2, linesCompared: 3 });
        expect(found.variances.map((v) => [v.lineCode, v.formerAmount, v.erpAmount, v.differenceAmount]).sort()).toEqual([
            ['304', '35999', '36000', '1'], ['305', '1200', null, null], ['4019', null, '-60000', null],
        ]);
    });

    it('does not answer with an old value once more goods moved', async () => {
        await c.sold(w, item.id, '1');
        expect(await refusal(check(IN_STOCK))).toMatchObject({ waits: 'STOCK_NOT_COSTED' });
        await c.run();
        expect(await check(IN_STOCK)).toMatchObject({ checkResult: 'DIFFERS', variances: [expect.objectContaining({ lineCode: '304', erpAmount: '30000', differenceAmount: '-6000' })] });
        expect(await check({ ...IN_STOCK, [COST_ACCOUNTS.inventoryAccount]: '300.00' })).toMatchObject({ checkResult: 'MATCHES', linesCompared: 2 });
    });
});
