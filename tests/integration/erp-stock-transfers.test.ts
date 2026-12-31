/**
 * Stock carried from one warehouse to another (Inflect Business P25.2b):
 * dispatch, receipts, units that did not arrive, and what every read says
 * while they are on their way, against the real database.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { withSeatsFor } from '../helpers/module-seats';
import { stockDayOf } from '@/lib/erp/stock';
import { dispatchErpStock, receiveErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import {
    dispatchErpStockTransfer, getErpStockTransfer, listErpStockTransfers, receiveErpStockTransfer, type StockTransferAnswer,
} from '@/app-layer/usecases/erp/stock-transfers';
import { getStockException, listStockExceptions, reportMissingStock, resolveStockException } from '@/app-layer/usecases/erp/stock-exceptions';
import { getErpStockConservation, getErpWarehouseRecovery } from '@/app-layer/usecases/erp/stock-recovery';
import { freezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { getErpStockAvailability, reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';
import { getErpWarehouse } from '@/app-layer/usecases/erp/warehouses';
import type { StockExceptionResolution } from '@/lib/erp/stock-transfers';
import type { RequestContext } from '@/app-layer/types';

let mockBrake = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return mockBrake;
    },
}));

/** The act that is cut off after it has written its movement and before it commits. */
let mockInterrupted: string | null = null;
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual<typeof import('@/app-layer/events/audit')>('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: Parameters<typeof actual.logEvent>) =>
            args[2].action === mockInterrupted ? Promise.reject(new Error('interrupted')) : actual.logEvent(...args),
    };
});

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstt');
const { T1, T2, T3 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;

const day = (offset: number): string => stockDayOf(new Date(Date.now() + offset * 86_400_000));
type Sending = Parameters<typeof dispatchErpStockTransfer>[1]['lines'];
const send = (from: StockWarehouse, to: StockWarehouse, lines: Sending, commandId = stockCommand()) =>
    dispatchErpStockTransfer(clerk, { fromWarehouseId: from.id, toWarehouseId: to.id, lines, commandId });
const arrive = (sent: StockTransferAnswer, binId: string, quantity?: string, commandId = stockCommand()) =>
    receiveErpStockTransfer(clerk, sent.transfer.id, { lines: [{ transferLineId: sent.transfer.lines[0].id, binId, quantity }], commandId });
const missing = (sent: StockTransferAnswer, quantity?: string, ctx = clerk, commandId = stockCommand()) =>
    reportMissingStock(ctx, { transferId: sent.transfer.id, transferLineId: sent.transfer.lines[0].id, quantity, commandId });
/** One item with `quantity` at a first warehouse, and an empty second one. */
async function pair(quantity = '10'): Promise<{ item: StockItemRecord; a: StockWarehouse; b: StockWarehouse }> {
    const item = await stock.item();
    const a = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity }]);
    return { item, a, b: await stock.erpWarehouse() };
}
const conserved = async (itemId: string) => (await getErpStockConservation(clerk, { itemId })).items[0];
/** `onHand/available/inTransit` over the two warehouses. */
async function standing(itemId: string): Promise<string> {
    const { totals } = await getErpStockAvailability(clerk, { itemId });
    return `${totals.onHand}/${totals.available}/${totals.inTransit}`;
}

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    owner = await world.ctxOf(T1, 'owner');
    controller = await world.ctxOf(T1, 'controller');
    clerk = await world.ctxOf(T1, 'clerk');
}, 60_000);

beforeEach(() => {
    mockBrake = true;
    mockInterrupted = null;
});

afterAll(async () => {
    await world.tearDown(stockTables(prisma));
    await prisma.$disconnect();
}, 60_000);

describe('ten at the source, four sent, three arrived', () => {
    /** The phase's failure case, up to the unit nobody can find. */
    async function threeOfFour() {
        const { item, a, b } = await pair('10');
        const commandId = stockCommand();
        const sent = await send(a, b, [{ itemId: item.id, quantity: '4' }], commandId);
        expect(sent).toMatchObject({ replayed: false, transfer: { status: 'IN_TRANSIT', lines: [{ sent: '4', inTransit: '4', receivable: '4', arrived: '0' }] } });
        expect(await standing(item.id)).toBe('6/6/4');

        // The receipt is cut off after its movement was written: none of it stays.
        const receipt = stockCommand();
        mockInterrupted = 'ERP_STOCK_TRANSFER_RECEIVED';
        await expect(arrive(sent, b.a1, '3', receipt)).rejects.toThrow('interrupted');
        mockInterrupted = null;
        expect(await stock.balance(b.id, item.id)).toBe('0/0');
        expect(await standing(item.id)).toBe('6/6/4');
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', onHand: '6', inTransit: '4', accounted: '10', journal: '10' });

        // The dispatch sent again changes nothing.
        const again = await send(a, b, [{ itemId: item.id, quantity: '4' }], commandId);
        expect(again).toMatchObject({ replayed: true, movement: { id: sent.movement.id }, transfer: { id: sent.transfer.id, status: 'IN_TRANSIT', version: 1 } });
        expect(await stock.balance(a.id, item.id)).toBe('6/0');
        expect(await prisma.erpStockTransfer.count({ where: { tenantId: T1, fromWarehouseId: a.id } })).toBe(1);

        const got = await arrive(sent, b.a1, '3', receipt);
        expect(got).toMatchObject({ replayed: false, transfer: { status: 'PARTIALLY_RECEIVED' }, movement: { kind: 'TRANSFER_IN' } });
        const { exception } = await missing(sent);
        expect(exception).toMatchObject({ state: 'OPEN', quantity: '1', warehouseId: b.id, fromWarehouseId: a.id, itemSku: item.sku });
        return { item, a, b, sent, got, exception };
    }

    it('six stay, three arrive, one is in transit and unresolved, and the ten reconcile company-wide', async () => {
        const { item, a, b, sent, got, exception } = await threeOfFour();
        expect(await stock.balance(a.id, item.id)).toBe('6/0');
        expect(await stock.balance(b.id, item.id)).toBe('3/0');
        expect(await standing(item.id)).toBe('9/9/1');
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', onHand: '9', inTransit: '1', missing: '1', journal: '10', accounted: '10' });
        const transfer = await getErpStockTransfer(clerk, sent.transfer.id);
        expect(transfer.lines[0]).toMatchObject({ sent: '4', arrived: '3', missing: '1', inTransit: '1', receivable: '0' });
        // Both warehouses' journal numbers and the exception are the evidence.
        expect(transfer.movements.map((m) => `${m.kind}@${m.warehouseId}#${m.movementNumber}`)).toEqual([
            `TRANSFER_OUT@${a.id}#${sent.movement.movementNumber}`, `TRANSFER_IN@${b.id}#${got.movement.movementNumber}`,
        ]);
        expect(transfer.exceptions.map((e) => e.id)).toEqual([exception.id]);
        expect(transfer.can).toEqual({ receive: false, reportMissing: false });
        for (const w of [a, b]) expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED', different: 0 });
        // A unit that is missing does not arrive in a receipt as well.
        expect(await reasonOf(arrive(sent, b.a1, '1'))).toBe('ERP_STOCK_TRANSFER_EXCEEDED');
        expect(await reasonOf(missing(sent, '1'))).toBe('ERP_STOCK_TRANSFER_EXCEEDED');

        const recovery = await getErpWarehouseRecovery(clerk, b.id);
        expect(recovery).toMatchObject({
            label: 'LIVE', reconciliation: { state: 'RECONCILED' }, lastMovement: { movementNumber: got.movement.movementNumber },
            transfersIn: { items: [{ id: sent.transfer.id }], truncated: false }, transfersOut: { items: [] }, openExceptions: { items: [{ id: exception.id }] },
        });
        expect((await getErpWarehouseRecovery(clerk, a.id)).transfersOut.items.map((t) => t.id)).toEqual([sent.transfer.id]);

        // Somebody has one task about it, reached from the exception.
        const task = await prisma.task.findFirstOrThrow({ where: { tenantId: T1, id: exception.taskId ?? '' }, include: { links: true } });
        expect(task).toMatchObject({ sourceModule: 'ERP', assigneeUserId: clerk.userId, createKey: `erp:stock-exception:${exception.id}`, status: 'OPEN' });
        expect(task.links.map((l) => `${l.entityType}:${l.entityId}`)).toEqual([`STOCK_EXCEPTION:${exception.id}`]);
    });

    it.each<[StockExceptionResolution, string, string, string]>([
        // How it ended, then the source, the destination and the company's journal.
        ['FOUND', '6/0', '4/0', '10'],
        ['RETURNED_TO_SOURCE', '7/0', '3/0', '10'],
        ['WRITTEN_OFF', '6/0', '3/0', '9'],
    ])('%s ends it once and leaves %s and %s', async (outcome, source, destination, journal) => {
        const { item, a, b, sent, exception } = await threeOfFour();
        const by = outcome === 'WRITTEN_OFF' ? controller : clerk;
        const commandId = stockCommand();
        const input = { outcome, binId: outcome === 'RETURNED_TO_SOURCE' ? a.b1 : b.b1, commandId };
        const answers = await Promise.all([1, 2, 3].map(() => resolveStockException(by, exception.id, input)));
        expect(answers.map((x) => x.replayed).sort()).toEqual([false, true, true]);
        expect(new Set(answers.map((x) => x.movement.id)).size).toBe(1);
        expect(answers[0].exception).toMatchObject({ state: 'RESOLVED', outcome, resolvedByUserId: by.userId, can: { resolve: false, writeOff: false } });
        expect(answers[0].transfer).toMatchObject({ status: 'COMPLETED', lines: [{ sent: '4', inTransit: '0', missing: '0' }] });
        expect(await reasonOf(resolveStockException(by, exception.id, { ...input, commandId: stockCommand() }))).toBe('ERP_STOCK_EXCEPTION_RESOLVED');

        expect(await stock.balance(a.id, item.id)).toBe(source);
        expect(await stock.balance(b.id, item.id)).toBe(destination);
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', inTransit: '0', missing: '0', journal, accounted: journal });
        for (const w of [a, b]) expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED' });
        const done = await getErpStockTransfer(clerk, sent.transfer.id);
        expect(done.lines[0]).toMatchObject({
            arrived: outcome === 'FOUND' ? '4' : '3', returned: outcome === 'RETURNED_TO_SOURCE' ? '1' : '0', writtenOff: outcome === 'WRITTEN_OFF' ? '1' : '0',
        });
        expect((await prisma.task.findUniqueOrThrow({ where: { id: exception.taskId ?? '' } })).status).toBe('CLOSED');
        expect((await getErpWarehouseRecovery(clerk, b.id)).openExceptions.items).toEqual([]);
        if (outcome === 'WRITTEN_OFF') {
            // Every unit that was sent is in the journal, and so is where the missing one went.
            const correction = await prisma.erpStockCorrection.findUniqueOrThrow({ where: { id: answers[0].exception.correctionId ?? '' } });
            expect(correction).toMatchObject({ status: 'APPROVED', preparedByUserId: clerk.userId, decidedByUserId: controller.userId });
            const sum = await prisma.erpStockMovementLine.aggregate({ where: { tenantId: T1, itemId: item.id, kind: 'TRANSFER_IN' }, _sum: { onHandDelta: true } });
            expect(String(sum._sum.onHandDelta)).toBe('4');
        }
    });

    it('a write-off takes another person who may approve', async () => {
        const { b, sent } = await threeOfFour();
        const own = (await listStockExceptions(owner, { transferId: sent.transfer.id })).items[0];
        const input = () => ({ outcome: 'WRITTEN_OFF' as const, binId: b.a1, commandId: stockCommand() });
        await expect(resolveStockException(clerk, own.id, input())).rejects.toMatchObject({ status: 403 });
        expect(own.can).toEqual({ resolve: true, writeOff: true });
        // The reporter holding the key is refused as well, and it is on record.
        const { item, a, b: d } = await pair('2');
        const theirs = await send(a, d, [{ itemId: item.id, quantity: '2' }]);
        const { exception } = await missing(theirs, '2', owner);
        expect(exception.can).toEqual({ resolve: true, writeOff: false });
        expect(await reasonOf(resolveStockException(owner, exception.id, { ...input(), binId: d.a1 }))).toBe('ERP_STOCK_SECOND_PERSON');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: exception.id } })).toBe(1);
        expect(await reasonOf(resolveStockException(controller, exception.id, { ...input(), binId: d.a1 }))).toBe('resolved');
    });
});

describe('what travels with a transfer', () => {
    it('a lot keeps its code and its day, and the soonest leaves first', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const a = await stock.erpWarehouse();
        const b = await stock.erpWarehouse();
        await receiveErpStock(clerk, {
            warehouseId: a.id, commandId: stockCommand(),
            lines: [
                { itemId: item.id, binId: a.a1, quantity: '6', lotCode: 'LATER', expiryDay: day(60) },
                { itemId: item.id, binId: a.b1, quantity: '4', lotCode: 'SOONER', expiryDay: day(10) },
                { itemId: item.id, binId: a.a1, quantity: '2', lotCode: 'SOONER', expiryDay: day(10) },
            ],
        });
        const sent = await send(a, b, [{ itemId: item.id, quantity: '7' }]);
        // One lot taken from two bins is one line on the way.
        expect(sent.transfer.lines.map((l) => `${l.lotCode}:${l.expiryDay}:${l.sent}`)).toEqual([`SOONER:${day(10)}:6`, `LATER:${day(60)}:1`]);
        const got = await receiveErpStockTransfer(clerk, sent.transfer.id, {
            lines: sent.transfer.lines.map((l) => ({ transferLineId: l.id, binId: b.a1 })), commandId: stockCommand(),
        });
        expect(got.transfer.status).toBe('COMPLETED');
        expect(got.movement.lines.map((l) => `${l.lotCode}:${l.onHandDelta}`)).toEqual(['SOONER:6', 'LATER:1']);
        const { movement } = await dispatchErpStock(clerk, { warehouseId: b.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() });
        expect(movement.lines[0].lotCode).toBe('SOONER');
    });

    it('a serial is in one place: gone from the source, not yet there, then there', async () => {
        const item = await stock.item('SERIAL');
        const a = await stock.erpWarehouse((x) => ['S1', 'S2', 'S3'].map((serialCode) => ({ itemId: item.id, binId: x.a1, serialCode })));
        const b = await stock.erpWarehouse();
        const sent = await send(a, b, [{ itemId: item.id, serialCodes: ['S1', 'S2'] }]);
        expect(sent.transfer.lines.map((l) => l.serialCode)).toEqual(['S1', 'S2']);
        const sell = (w: StockWarehouse, code: string) =>
            reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, serialCodes: [code] }], commandId: stockCommand() }));
        expect([await sell(a, 'S1'), await sell(b, 'S1')]).toEqual(['ERP_STOCK_INSUFFICIENT', 'ERP_STOCK_INSUFFICIENT']);
        await arrive(sent, b.a1);
        const second = { ...sent, transfer: { ...sent.transfer, lines: [sent.transfer.lines[1]] } };
        const { exception } = await missing(second);
        expect(exception.serialCode).toBe('S2');
        expect([await sell(a, 'S1'), await sell(b, 'S1'), await sell(b, 'S2')]).toEqual(['ERP_STOCK_INSUFFICIENT', 'resolved', 'ERP_STOCK_INSUFFICIENT']);
        await resolveStockException(clerk, exception.id, { outcome: 'RETURNED_TO_SOURCE', binId: a.a1, commandId: stockCommand() });
        expect([await sell(b, 'S2'), await sell(a, 'S2')]).toEqual(['ERP_STOCK_INSUFFICIENT', 'resolved']);
    });
});

describe('at the same moment', () => {
    it('ten receipts of one transfer: as many as were sent, and no more', async () => {
        const { item, a, b } = await pair('4');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '4' }]);
        const answers = await Promise.all(Array.from({ length: 10 }, () => reasonOf(arrive(sent, b.a1, '1'))));
        expect(answers.filter((r) => r === 'resolved')).toHaveLength(4);
        expect(new Set(answers.filter((r) => r !== 'resolved'))).toEqual(new Set(['ERP_STOCK_TRANSFER_EXCEEDED']));
        expect(await stock.balance(b.id, item.id)).toBe('4/0');
        expect(await getErpStockTransfer(clerk, sent.transfer.id)).toMatchObject({ status: 'COMPLETED', version: 5 });
    });

    it('one receipt command sent ten times arrives once', async () => {
        const { item, a, b } = await pair('4');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '4' }]);
        const commandId = stockCommand();
        const answers = await Promise.all(Array.from({ length: 10 }, () => arrive(sent, b.a1, '1', commandId)));
        expect(answers.filter((x) => !x.replayed)).toHaveLength(1);
        expect(await stock.balance(b.id, item.id)).toBe('1/0');
    });

    it('a receipt and a missing report of the last unit: one of them', async () => {
        const { item, a, b } = await pair('1');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '1' }]);
        const answers = await Promise.all([reasonOf(arrive(sent, b.a1)), reasonOf(missing(sent)), reasonOf(arrive(sent, b.b1)), reasonOf(missing(sent))]);
        expect(answers.filter((r) => r === 'resolved')).toHaveLength(1);
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', accounted: '1' });
    });

    it.each([1, 2, 3])('a transfer and a sale of the last unit leave one winner (%i)', async () => {
        const { item, a, b } = await pair('1');
        const line = [{ itemId: item.id, quantity: '1' }];
        const [carried, ...rest] = await Promise.all([
            reasonOf(send(a, b, line)),
            reasonOf(dispatchErpStock(clerk, { warehouseId: a.id, lines: line, commandId: stockCommand() })),
            reasonOf(reserveErpStock(clerk, { warehouseId: a.id, lines: line, commandId: stockCommand() })),
        ]);
        expect([carried, ...rest].sort()).toEqual(['ERP_STOCK_INSUFFICIENT', 'ERP_STOCK_INSUFFICIENT', 'resolved']);
        expect(await prisma.erpStockTransfer.count({ where: { fromWarehouseId: a.id } })).toBe(carried === 'resolved' ? 1 : 0);
        expect((await conserved(item.id)).state).toBe('CONSERVED');
    });

    it('two warehouses sending to each other never wait in a circle, and numbers have no gap', async () => {
        const item = await stock.item();
        const open = () => stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const [a, b] = [await open(), await open()];
        const line = [{ itemId: item.id, quantity: '1' }];
        const sent = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? send(a, b, line) : send(b, a, line))));
        const numbers = sent.map((s) => s.transfer.transferNumber).sort((x, y) => x - y);
        expect(numbers).toEqual(numbers.map((_, i) => numbers[0] + i));
        expect(await standing(item.id)).toBe('12/12/8');
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', accounted: '20' });
    });
});

describe('what is refused', () => {
    it('the same command with other content, and an act nobody can mean', async () => {
        const { item, a, b } = await pair('10');
        const commandId = stockCommand();
        const sent = await send(a, b, [{ itemId: item.id, quantity: '4' }], commandId);
        expect(await reasonOf(send(a, b, [{ itemId: item.id, quantity: '5' }], commandId))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect(await reasonOf(send(b, a, [{ itemId: item.id, quantity: '4' }], commandId))).toBe('ERP_STOCK_COMMAND_REUSED');
        const receipt = stockCommand();
        await arrive(sent, b.a1, '1', receipt);
        expect(await reasonOf(arrive(sent, b.a1, '2', receipt))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect((await arrive(sent, b.a1, '1', receipt)).replayed).toBe(true);
        const report = stockCommand();
        const first = await missing(sent, '1', clerk, report);
        expect(await missing(sent, '1', clerk, report)).toMatchObject({ replayed: true, exception: { id: first.exception.id } });
        expect(await reasonOf(missing(sent, '2', clerk, report))).toBe('ERP_STOCK_COMMAND_REUSED');

        expect(await reasonOf(send(a, a, [{ itemId: item.id, quantity: '1' }]))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(send(a, b, [{ itemId: item.id, quantity: '7' }]))).toBe('ERP_STOCK_INSUFFICIENT');
        expect(await reasonOf(arrive(sent, b.a1, '3'))).toBe('ERP_STOCK_TRANSFER_EXCEEDED');
        // A bin of the source is no place to put it down.
        await expect(arrive(sent, a.a1, '1')).rejects.toMatchObject({ status: 404 });
        const early = new Date(Date.now() - 600_000).toISOString();
        expect(await reasonOf(receiveErpStockTransfer(clerk, sent.transfer.id, {
            lines: [{ transferLineId: sent.transfer.lines[0].id, binId: b.a1, quantity: '1' }], occurredAt: early, commandId: stockCommand(),
        }))).toBe('ERP_STOCK_TRANSFER_BEFORE_DISPATCH');
        const reader = await world.ctxOf(T1, 'reader');
        expect(await reasonOf(reportMissingStock(clerk, {
            transferId: sent.transfer.id, transferLineId: sent.transfer.lines[0].id, quantity: '1', assigneeUserId: reader.userId, commandId: stockCommand(),
        }))).toBe('ERP_STOCK_ASSIGNEE_INELIGIBLE');
        // Nor somebody without a seat, where ERP is bought by the seat (#6939).
        const other = await world.ctxOf(T1, 'owner');
        expect(await withSeatsFor(prisma, T1, 'ERP', [clerk.userId as string], () => reasonOf(reportMissingStock(clerk, {
            transferId: sent.transfer.id, transferLineId: sent.transfer.lines[0].id, quantity: '1', assigneeUserId: other.userId, commandId: stockCommand(),
        })))).toBe('ERP_PERSON_WITHOUT_SEAT');
        expect(await stock.balance(b.id, item.id)).toBe('1/0');
    });

    it('held stock, another system\'s warehouse, and each half of a frozen one', async () => {
        const { item, a, b } = await pair('4');
        const line = [{ itemId: item.id, quantity: '1' }];
        const external = await stock.externalWarehouse();
        expect(await reasonOf(send(a, external, line))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        expect(await reasonOf(send(external, a, line))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        await reserveErpStock(clerk, { warehouseId: a.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        expect(await reasonOf(send(a, b, [{ itemId: item.id, quantity: '3' }]))).toBe('ERP_STOCK_INSUFFICIENT');

        await receiveErpStock(clerk, { warehouseId: b.id, lines: [{ itemId: item.id, binId: b.a1, quantity: '1' }], commandId: stockCommand() });
        const { version } = (await getErpWarehouse(clerk, b.id)).warehouse;
        await freezeErpWarehouse(owner, b.id, { expectedVersion: version, freezeCode: 'STOCK_COUNT' });
        expect(await reasonOf(send(b, a, line))).toBe('ERP_WAREHOUSE_FROZEN');
        const sent = await send(a, b, line);
        expect(await reasonOf(arrive(sent, b.a1))).toBe('ERP_WAREHOUSE_FROZEN');
        expect(await standing(item.id)).toBe('4/1/1');
    });

    it('while stock writes are paused: nothing moves, a missing unit is still put on record', async () => {
        const { item, a, b } = await pair('4');
        const line = [{ itemId: item.id, quantity: '2' }];
        const commandId = stockCommand();
        const sent = await send(a, b, line, commandId);
        mockBrake = false;
        expect(await reasonOf(send(a, b, line))).toBe('ERP_STOCK_WRITES_PAUSED');
        expect((await send(a, b, line, commandId)).replayed).toBe(true);
        expect(await reasonOf(arrive(sent, b.a1))).toBe('ERP_STOCK_WRITES_PAUSED');
        const { exception } = await missing(sent, '1');
        expect(await reasonOf(resolveStockException(clerk, exception.id, { outcome: 'FOUND', binId: b.a1, commandId: stockCommand() }))).toBe('ERP_STOCK_WRITES_PAUSED');
        expect(await conserved(item.id)).toMatchObject({ state: 'CONSERVED', inTransit: '2', missing: '1' });
    });
});

describe('who may, and what is read', () => {
    it('a reader and an auditor read transfers and exceptions and change nothing', async () => {
        const { item, a, b } = await pair('4');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '2' }]);
        const { exception } = await missing(sent, '1');
        const line = { transferLineId: sent.transfer.lines[0].id };
        for (const person of ['reader', 'auditor'] as const) {
            const ctx = await world.ctxOf(T1, person);
            const commandId = stockCommand();
            const acts = [
                () => dispatchErpStockTransfer(ctx, { fromWarehouseId: a.id, toWarehouseId: b.id, lines: [{ itemId: item.id, quantity: '1' }], commandId }),
                () => receiveErpStockTransfer(ctx, sent.transfer.id, { lines: [{ ...line, binId: b.a1 }], commandId }),
                () => reportMissingStock(ctx, { transferId: sent.transfer.id, ...line, commandId }),
                () => resolveStockException(ctx, exception.id, { outcome: 'FOUND', binId: b.a1, commandId }),
                () => resolveStockException(ctx, exception.id, { outcome: 'WRITTEN_OFF', binId: b.a1, commandId }),
            ];
            for (const act of acts) await expect(act()).rejects.toMatchObject({ status: 403 });
            expect((await getErpStockTransfer(ctx, sent.transfer.id)).can).toEqual({ receive: false, reportMissing: false });
            expect((await getStockException(ctx, exception.id)).can).toEqual({ resolve: false, writeOff: false });
        }
    });

    it('an unattended key moves a transfer and never says a unit is missing or found', async () => {
        const { item, a, b } = await pair('4');
        const key: RequestContext = { ...clerk, apiKeyId: 'key-1' };
        const sent = await dispatchErpStockTransfer(key, { fromWarehouseId: a.id, toWarehouseId: b.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        expect(sent.transfer.can).toEqual({ receive: true, reportMissing: false });
        await expect(missing(sent, '1', key)).rejects.toMatchObject({ status: 403 });
        const { exception } = await missing(sent, '1');
        await expect(resolveStockException(key, exception.id, { outcome: 'FOUND', binId: b.a1, commandId: stockCommand() })).rejects.toMatchObject({ status: 403 });
    });

    it('another workspace finds none of it, and a workspace without ERP nothing at all', async () => {
        const { item, a, b } = await pair('4');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '2' }]);
        const { exception } = await missing(sent, '1');
        const other = await world.ctxOf(T2, 'owner2');
        const commandId = stockCommand();
        for (const act of [
            () => getErpStockTransfer(other, sent.transfer.id), () => getStockException(other, exception.id), () => getErpWarehouseRecovery(other, b.id),
            () => getErpStockConservation(other, { itemId: item.id }),
            () => receiveErpStockTransfer(other, sent.transfer.id, { lines: [{ transferLineId: sent.transfer.lines[0].id, binId: b.a1 }], commandId }),
            () => dispatchErpStockTransfer(other, { fromWarehouseId: a.id, toWarehouseId: b.id, lines: [{ itemId: item.id, quantity: '1' }], commandId }),
            () => reportMissingStock(other, { transferId: sent.transfer.id, transferLineId: sent.transfer.lines[0].id, commandId }),
            () => resolveStockException(other, exception.id, { outcome: 'FOUND', binId: b.a1, commandId }),
        ]) await expect(act()).rejects.toMatchObject({ status: 404 });
        expect((await listErpStockTransfers(other)).items).toEqual([]);
        expect((await listStockExceptions(other)).items).toEqual([]);
        const none = await world.ctxOf(T3, 'owner3');
        for (const act of [() => listErpStockTransfers(none), () => listStockExceptions(none), () => getErpStockConservation(none)]) await expect(act()).rejects.toMatchObject({ status: 404 });
    });

    it('pages both lists without repeating a row, and filters them', async () => {
        const { item, a, b } = await pair('10');
        const line = [{ itemId: item.id, quantity: '2' }];
        const sent = [await send(a, b, line), await send(a, b, line), await send(a, b, line)];
        await arrive(sent[0], b.a1);
        const walked: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await listErpStockTransfers(clerk, { warehouseId: b.id, pageSize: 2, cursor });
            walked.push(...page.items.map((t) => t.id));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(walked).toEqual(sent.map((s) => s.transfer.id).reverse());
        const { exception } = await missing(sent[1], '1');
        expect((await listErpStockTransfers(clerk, { itemId: item.id, open: true })).items.map((t) => [t.id, t.openExceptions])).toEqual([
            [sent[2].transfer.id, 0], [sent[1].transfer.id, 1],
        ]);
        expect((await listErpStockTransfers(clerk, { warehouseId: a.id, status: 'COMPLETED' })).items.map((t) => t.id)).toEqual([sent[0].transfer.id]);
        // Either end of the transfer finds what went missing on the way.
        for (const warehouseId of [a.id, b.id]) {
            expect((await listStockExceptions(clerk, { warehouseId, state: 'OPEN' })).items.map((e) => e.id)).toEqual([exception.id]);
        }
        expect((await listStockExceptions(clerk, { warehouseId: b.id, state: 'RESOLVED' })).items).toEqual([]);
    });

    it('is recorded by ids, codes and numbers only', async () => {
        const { item, a, b } = await pair('4');
        const sent = await send(a, b, [{ itemId: item.id, quantity: '2' }]);
        const { exception } = await missing(sent, '1');
        const rows = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: { in: [sent.transfer.id, exception.id] }, action: { startsWith: 'ERP_STOCK' } } });
        expect(rows.map((r) => r.action).sort()).toEqual(['ERP_STOCK_EXCEPTION_REPORTED', 'ERP_STOCK_TRANSFER_DISPATCHED']);
        for (const row of rows) expect(JSON.stringify(row.detailsJson)).not.toMatch(/@|erpstt-clerk/);
    });
});
