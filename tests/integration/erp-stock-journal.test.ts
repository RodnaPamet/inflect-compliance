/**
 * The ERP stock journal's direct acts (Inflect Business P25.2a) against the
 * real database: what they move, that a repeat moves nothing, that lots,
 * serial numbers, quarantine and expiry hold, and that two people reaching
 * for the last unit, or for two items in opposite orders, both get an answer.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockWorld } from '../helpers/erp-stock-fixture';
import { stockDayOf, sumAvailability } from '@/lib/erp/stock';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import {
    dispatchErpStock, receiveErpStock, relocateErpStock, releaseErpStock, reserveErpStock,
} from '@/app-layer/usecases/erp/stock-movements';
import { decideStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import {
    getErpStockAvailability, getErpStockMovement, getErpWarehouseJournal, listErpStockBalances, listErpStockMovements,
    listErpStockReservations, reconcileWarehouse,
} from '@/app-layer/usecases/erp/stock-reads';
import type { RequestContext } from '@/app-layer/types';

let mockBrake = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return mockBrake;
    },
}));

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstk');
const { T1, T2 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;

const available = async (itemId: string, warehouseId: string) =>
    (await getErpStockAvailability(clerk, { itemId, warehouseId })).warehouses[0];

const day = (offset: number): string => stockDayOf(new Date(Date.now() + offset * 86_400_000));

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    owner = await world.ctxOf(T1, 'owner');
    controller = await world.ctxOf(T1, 'controller');
    clerk = await world.ctxOf(T1, 'clerk');
}, 60_000);

afterAll(async () => {
    await world.tearDown(stockTables(prisma));
    await prisma.$disconnect();
}, 60_000);

afterEach(() => {
    mockBrake = true;
});

describe('receive, reserve, release, dispatch', () => {
    it('ten opened, four reserved and dispatched leaves six on hand and six available', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const reserved = await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '4' }], commandId: stockCommand() });
        expect(await stock.balance(w.id, item.id)).toBe('10/4');
        const reservationId = reserved.movement.lines[0].reservationId as string;
        const sent = await dispatchErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId }], commandId: stockCommand() });
        expect(sent.movement.lines).toMatchObject([{ onHandDelta: '-4', reservedDelta: '-4', reservationId }]);
        expect((await available(item.id, w.id)).figures).toEqual({ onHand: '6', reserved: '0', quarantined: '0', expired: '0', available: '6' });
        // Every unit that came or went is one cost event, for the valuation that comes later.
        const costs = await prisma.erpCostEvent.findMany({ where: { tenantId: T1, itemId: item.id }, orderBy: { quantity: 'desc' } });
        expect(costs.map((c) => `${c.kind}:${c.quantity}`)).toEqual(['OPENING:10', 'DISPATCH:-4']);
        expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED', different: 0 });
    });

    it('a repeated command changes nothing, brake or no brake, and other content under it is refused', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const receive = { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '5' }], commandId: stockCommand() };
        const first = await receiveErpStock(clerk, receive);
        const reserve = { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() };
        const held = await reserveErpStock(clerk, reserve);
        const reservationId = held.movement.lines[0].reservationId as string;
        const dispatch = { warehouseId: w.id, reservations: [{ reservationId }], commandId: stockCommand() };
        const sent = await dispatchErpStock(clerk, dispatch);
        mockBrake = false;
        expect(await receiveErpStock(clerk, receive)).toEqual({ movement: first.movement, replayed: true });
        expect(await reserveErpStock(clerk, reserve)).toEqual({ movement: held.movement, replayed: true });
        expect(await dispatchErpStock(clerk, dispatch)).toEqual({ movement: sent.movement, replayed: true });
        expect(await reasonOf(receiveErpStock(clerk, { ...receive, commandId: stockCommand() }))).toBe('ERP_STOCK_WRITES_PAUSED');
        mockBrake = true;
        expect(await reasonOf(receiveErpStock(clerk, { ...receive, lines: [{ itemId: item.id, binId: w.a1, quantity: '6' }] }))).toBe('ERP_STOCK_COMMAND_REUSED');
        expect(await stock.balance(w.id, item.id)).toBe('3/0');
        expect(await prisma.erpStockMovement.count({ where: { warehouseId: w.id } })).toBe(3);
    });

    it('a release gives back part, then no more than is left', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const { movement } = await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '8' }], orderReference: 'Phone order', commandId: stockCommand() });
        const reservationId = movement.lines[0].reservationId as string;
        const release = (quantity?: string) => releaseErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId, quantity }], commandId: stockCommand() });
        await release('3');
        expect((await listErpStockReservations(clerk, { warehouseId: w.id })).items).toMatchObject([{ id: reservationId, quantity: '8', released: '3', consumed: '0', open: '5' }]);
        expect(await reasonOf(release('6'))).toBe('ERP_STOCK_RESERVATION_SPENT');
        // Free stock is what nobody holds: five are held, five are free.
        expect(await reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '6' }], commandId: stockCommand() }))).toBe('ERP_STOCK_INSUFFICIENT');
        await release();
        expect((await listErpStockReservations(clerk, { warehouseId: w.id })).items).toEqual([]);
        expect(await reasonOf(release())).toBe('ERP_STOCK_RESERVATION_SPENT');
        expect(await stock.balance(w.id, item.id)).toBe('10/0');
    });

    it('takes a box of twelve as twelve and keeps what was entered', async () => {
        const item = await stock.item();
        await prisma.erpItemUnitConversion.create({ data: { tenantId: T1, itemId: item.id, unitId: stock.boxId, numerator: 12, denominator: 1 } });
        const w = await stock.erpWarehouse();
        const { movement } = await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '2', unitId: stock.boxId }], commandId: stockCommand() });
        expect(movement.lines).toMatchObject([{ onHandDelta: '24', quantity: '2', unitCode: 'BOX' }]);
        expect(await reasonOf(receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '1.5' }], commandId: stockCommand() }))).toBe('ERP_FIELD_INVALID');
    });

    it('carries stock between bins without a cost, and never what is held', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        const carry = (quantity: string) => relocateErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId: w.a1, toBinId: w.b1, quantity }], commandId: stockCommand() });
        expect(await reasonOf(carry('4'))).toBe('ERP_STOCK_INSUFFICIENT');
        await carry('3');
        const { items } = await listErpStockBalances(clerk, { warehouseId: w.id, itemId: item.id });
        expect(items.map((b) => `${b.binCode}:${b.onHand}/${b.reserved}`).sort()).toEqual(['A1:2/2', 'B1:3/0']);
        expect(await prisma.erpCostEvent.count({ where: { itemId: item.id } })).toBe(1);
    });
});

describe('lots, expiry and quarantine', () => {
    it('one delivery is split across two lots, and the soonest expiry leaves first', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const w = await stock.erpWarehouse();
        await receiveErpStock(clerk, {
            warehouseId: w.id, documentRef: 'Delivery 7', commandId: stockCommand(),
            lines: [
                { itemId: item.id, binId: w.a1, quantity: '6', lotCode: 'later', expiryDay: day(60) },
                { itemId: item.id, binId: w.a1, quantity: '4', lotCode: 'sooner', expiryDay: day(10) },
            ],
        });
        expect(await stock.balance(w.id, item.id)).toBe('10/0');
        const { movement } = await dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '5' }], commandId: stockCommand() });
        expect(movement.lines.map((l) => `${l.lotCode}:${l.onHandDelta}`)).toEqual(['SOONER:-4', 'LATER:-1']);
        // The same lot arrives again only with the same day.
        const again = (expiryDay: string) => receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '1', lotCode: 'Later', expiryDay }], commandId: stockCommand() });
        expect(await reasonOf(again(day(61)))).toBe('ERP_STOCK_LOT_EXPIRY_DIFFERS');
        expect(await reasonOf(again(day(60)))).toBe('resolved');
    });

    it('expired lots and quarantine bins are on hand and never available', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const w = await stock.erpWarehouse();
        await receiveErpStock(clerk, {
            warehouseId: w.id, commandId: stockCommand(),
            lines: [
                { itemId: item.id, binId: w.a1, quantity: '3', lotCode: 'OLD', expiryDay: day(-1) },
                { itemId: item.id, binId: w.a1, quantity: '1', lotCode: 'TODAY', expiryDay: day(0) },
                { itemId: item.id, binId: w.quarantine, quantity: '2', lotCode: 'HELD', expiryDay: day(30) },
            ],
        });
        const read = await available(item.id, w.id);
        expect(read).toMatchObject({ label: 'LIVE', figures: { onHand: '6', reserved: '0', quarantined: '2', expired: '3', available: '1' } });
        const act = (lotCode: string, binId?: string) => [{ itemId: item.id, quantity: '1', lotCode, binId }];
        for (const lines of [act('OLD'), act('HELD'), act('HELD', w.quarantine)]) {
            expect(await reasonOf(reserveErpStock(clerk, { warehouseId: w.id, lines, commandId: stockCommand() }))).toBe('ERP_STOCK_INSUFFICIENT');
            expect(await reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines, commandId: stockCommand() }))).toBe('ERP_STOCK_INSUFFICIENT');
        }
        // Good stock carried into quarantine stops being available, and back again.
        const carry = (fromBinId: string, toBinId: string) => relocateErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId, toBinId, quantity: '1', lotCode: 'TODAY' }], commandId: stockCommand() });
        await carry(w.a1, w.quarantine);
        expect((await available(item.id, w.id)).figures?.available).toBe('0');
        await carry(w.quarantine, w.b1);
        expect((await available(item.id, w.id)).figures?.available).toBe('1');
    });

    it('the availability read says what the pure rules say', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const w = await stock.erpWarehouse();
        await receiveErpStock(clerk, {
            warehouseId: w.id, commandId: stockCommand(),
            lines: [
                { itemId: item.id, binId: w.a1, quantity: '7', lotCode: 'X', expiryDay: day(5) },
                { itemId: item.id, binId: w.quarantine, quantity: '2', lotCode: 'Y', expiryDay: day(-5) },
                { itemId: item.id, binId: w.b1, quantity: '4', lotCode: 'Y', expiryDay: day(-5) },
            ],
        });
        await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '3' }], commandId: stockCommand() });
        const rows = await prisma.erpStockBalance.findMany({ where: { warehouseId: w.id, itemId: item.id }, include: { bin: true, lot: true } });
        const pure = sumAvailability(
            rows.map((r) => ({ onHand: quantityOf(r.onHand), reserved: quantityOf(r.reserved), binUse: r.bin.binUse, expiryDay: r.lot?.expiryDay?.toISOString().slice(0, 10) ?? null })),
            day(0),
        );
        expect((await available(item.id, w.id)).figures).toEqual(Object.fromEntries(Object.entries(pure).map(([k, v]) => [k, formatQuantity(v)])));
        expect(formatQuantity(pure.available)).toBe('4');
    });
});

describe('serial numbers', () => {
    it('a serial is received once, and again only after its receipt was undone', async () => {
        const item = await stock.item('SERIAL');
        const w = await stock.erpWarehouse();
        const receive = (serialCodes: string[], binId = w.a1) => receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId, serialCodes }], commandId: stockCommand() });
        const first = await receive(['sn-1', 'SN-2']);
        expect(first.movement.lines.map((l) => `${l.serialCode}:${l.onHandDelta}`)).toEqual(['SN-1:1', 'SN-2:1']);
        expect(await reasonOf(receive(['SN-1'], w.b1))).toBe('ERP_STOCK_SERIAL_ON_HAND');
        const undo = await prepareStockReversal(owner, { movementId: first.movement.id, commandId: stockCommand() });
        await decideStockCorrection(controller, undo.correction.id, { decision: 'APPROVE', contentHash: undo.correction.contentHash });
        expect(await reasonOf(receive(['SN-1'], w.b1))).toBe('resolved');
        // Gone to a customer, it still cannot arrive from a supplier a second time.
        await dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, serialCodes: ['SN-1'] }], commandId: stockCommand() });
        expect(await reasonOf(receive(['SN-1']))).toBe('ERP_STOCK_SERIAL_RECEIVED');
        expect(await reasonOf(receive(['SN-9', 'sn-9']))).toBe('ERP_FIELD_INVALID');
    });

    it('two receipts of one serial at once leave one', async () => {
        const item = await stock.item('SERIAL');
        const w = await stock.erpWarehouse();
        const answers = await Promise.all([w.a1, w.b1].map((binId) =>
            reasonOf(receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId, serialCodes: ['ONE'] }], commandId: stockCommand() }))));
        expect(answers.sort()).toEqual(['ERP_STOCK_SERIAL_ON_HAND', 'resolved']);
        expect(await stock.balance(w.id, item.id)).toBe('1/0');
    });
});

describe('at the same moment', () => {
    it.each([2, 10])('%i dispatches of the final unit leave one winner', async (n) => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '1' }]);
        const answers = await Promise.all(Array.from({ length: n }, () =>
            reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() }))));
        expect(answers.filter((a) => a === 'resolved')).toHaveLength(1);
        expect(answers.filter((a) => a === 'ERP_STOCK_INSUFFICIENT')).toHaveLength(n - 1);
        expect(await stock.balance(w.id, item.id)).toBe('0/0');
    }, 60_000);

    it('one command sent several times at once moves stock once', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const input = { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '3' }], commandId: stockCommand() };
        const answers = await Promise.all(Array.from({ length: 5 }, () => receiveErpStock(clerk, input)));
        expect(answers.filter((a) => !a.replayed)).toHaveLength(1);
        expect(new Set(answers.map((a) => a.movement.id)).size).toBe(1);
        expect(await stock.balance(w.id, item.id)).toBe('3/0');
    });

    it('two-item dispatches named in opposite orders never wait on each other in a circle', async () => {
        const [a, b] = [await stock.item(), await stock.item()];
        const w = await stock.erpWarehouse((x) => [a, b].map((i) => ({ itemId: i.id, binId: x.a1, quantity: '100' })));
        for (let round = 0; round < 12; round++) {
            const send = (items: { id: string }[]) =>
                reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines: items.map((i) => ({ itemId: i.id, quantity: '1' })), commandId: stockCommand() }));
            expect(await Promise.all([send([a, b]), send([b, a]), send([a, b]), send([b, a])])).toEqual(['resolved', 'resolved', 'resolved', 'resolved']);
        }
        expect(await stock.balance(w.id, a.id)).toBe('52/0');
        expect(await stock.balance(w.id, b.id)).toBe('52/0');
        const numbers = await prisma.erpStockMovement.findMany({ where: { tenantId: T1 }, orderBy: { movementNumber: 'asc' }, select: { movementNumber: true } });
        expect(numbers.map((m) => m.movementNumber)).toEqual(numbers.map((_, i) => i + 1));
    }, 120_000);
});

describe('who may, and what is read', () => {
    it('a reader and an auditor read the journal and change nothing', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '4' }]);
        for (const person of ['reader', 'auditor'] as const) {
            const ctx = await world.ctxOf(T1, person);
            const commandId = stockCommand();
            const lines = [{ itemId: item.id, quantity: '1' }];
            const acts = [
                receiveErpStock(ctx, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '1' }], commandId }),
                reserveErpStock(ctx, { warehouseId: w.id, lines, commandId }),
                releaseErpStock(ctx, { warehouseId: w.id, reservations: [{ reservationId: 'any-reservation' }], commandId }),
                dispatchErpStock(ctx, { warehouseId: w.id, lines, commandId }),
                relocateErpStock(ctx, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId: w.a1, toBinId: w.b1, quantity: '1' }], commandId }),
                prepareStockReversal(ctx, { movementId: 'any-movement', commandId }),
            ];
            for (const act of acts) await expect(act).rejects.toMatchObject({ status: 403 });
            expect((await listErpStockMovements(ctx, { warehouseId: w.id })).items).toHaveLength(1);
            expect((await listErpStockBalances(ctx, { warehouseId: w.id })).items).toHaveLength(1);
        }
        expect(await stock.balance(w.id, item.id)).toBe('4/0');
        const denied = await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: w.id } });
        expect(denied).toBeGreaterThanOrEqual(10);
    });

    it('another workspace finds nothing of it, and a workspace without ERP nothing at all', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '4' }]);
        const other = await world.ctxOf(T2, 'owner2');
        const movement = (await listErpStockMovements(clerk, { warehouseId: w.id })).items[0];
        await expect(getErpStockMovement(other, movement.id)).rejects.toMatchObject({ status: 404 });
        await expect(getErpStockAvailability(other, { itemId: item.id })).rejects.toMatchObject({ status: 404 });
        await expect(getErpWarehouseJournal(other, w.id)).rejects.toMatchObject({ status: 404 });
        await expect(reconcileWarehouse(other, w.id)).rejects.toMatchObject({ status: 404 });
        await expect(dispatchErpStock(other, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() })).rejects.toMatchObject({ status: 404 });
        await expect(listErpStockBalances(await world.ctxOf(world.T3, 'owner3'))).rejects.toMatchObject({ status: 404 });
    });

    it('pages the journal without repeating or losing a line, and says an empty warehouse is empty', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'EMPTY', places: 0 });
        for (const quantity of ['1', '2', '3', '4', '5']) {
            await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity }], commandId: stockCommand() });
        }
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await getErpWarehouseJournal(clerk, w.id, { pageSize: 2, cursor });
            seen.push(...page.items.map((l) => l.onHandDelta));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(seen).toEqual(['5', '4', '3', '2', '1']);
    });

    it('a movement is recorded by ids, codes and numbers only', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const { movement } = await receiveErpStock(clerk, { warehouseId: w.id, documentRef: 'Private note 42', lines: [{ itemId: item.id, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        const row = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: T1, action: 'ERP_STOCK_MOVEMENT_POSTED', entityId: movement.id } });
        expect(row.detailsJson).toMatchObject({ kind: 'RECEIPT', movementNumber: movement.movementNumber, lineCount: 1 });
        expect(JSON.stringify(row.detailsJson)).not.toContain('Private note');
    });
});
