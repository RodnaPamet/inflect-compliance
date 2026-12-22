/**
 * Who keeps a warehouse's stock, and what a second person decides (Inflect
 * Business P25.2a): ERP's takeover, handing back, freezing, corrections and
 * undoing a movement, against the real database.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { stockDayOf } from '@/lib/erp/stock';
import {
    decideStockActivation, getStockActivation, handBackErpStock, listStockActivations, prepareStockActivation,
} from '@/app-layer/usecases/erp/stock-activations';
import {
    decideStockCorrection, listStockCorrections, prepareStockCorrection, prepareStockReversal,
} from '@/app-layer/usecases/erp/stock-corrections';
import { dispatchErpStock, receiveErpStock, relocateErpStock, releaseErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { postStockMovementInTx, runStockTx } from '@/app-layer/usecases/erp/stock-journal';
import { getErpStockAvailability, getErpStockMovement, listErpStockBalances, listErpStockMovements, reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';
import type { RequestContext } from '@/app-layer/types';

let mockBrake = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return mockBrake;
    },
}));

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstd');
const { T1 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const openWindow = (warehouseId: string) => prisma.erpStockAuthority.findFirstOrThrow({ where: { warehouseId, validTo: null } });
const freeze = (warehouseId: string) =>
    prisma.erpWarehouse.update({
        where: { id: warehouseId },
        data: { status: 'FROZEN', frozenAt: new Date(), frozenByUserId: world.user.owner, freezeCode: 'STOCK_COUNT', version: { increment: 1 } },
    });
const receive = (w: StockWarehouse, itemId: string, quantity: string) =>
    receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId, binId: w.a1, quantity }], commandId: stockCommand() });
const dispatch = (w: StockWarehouse, itemId: string, quantity: string) =>
    dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId, quantity }], commandId: stockCommand() });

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

describe('ERP takes a warehouse over', () => {
    it('only after every reservation of the other system is taken over, and by a second person', async () => {
        const [a, b] = [await stock.item(), await stock.item()];
        const w = await stock.externalWarehouse();
        const input = {
            warehouseId: w.id, cutoverAt: ago(30), externalOutstandingRef: 'Old system list 12',
            lines: [
                { itemId: a.id, binId: w.a1, quantity: '10', externalReserved: '4' },
                { itemId: b.id, binId: w.b1, quantity: '5' },
            ],
        };
        // Stock held elsewhere is named with the list it comes from.
        expect(await reasonOf(prepareStockActivation(owner, { ...input, externalOutstandingRef: null, commandId: stockCommand() }))).toBe('ERP_FIELD_INVALID');
        const commandId = stockCommand();
        const { activation } = await prepareStockActivation(owner, { ...input, commandId });
        expect(activation.can).toEqual({ approve: false, reject: true });
        expect((await prepareStockActivation(owner, { ...input, commandId })).replayed).toBe(true);
        expect(await reasonOf(prepareStockActivation(owner, { ...input, commandId: stockCommand() }))).toBe('ERP_STOCK_ACTIVATION_WAITING');
        expect(await stock.balance(w.id, a.id)).toBe('0/0');

        const approve = { decision: 'APPROVE' as const, contentHash: activation.contentHash };
        expect(await reasonOf(decideStockActivation(owner, activation.id, { ...approve, acknowledgedLines: [1] }))).toBe('ERP_STOCK_SECOND_PERSON');
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId: activation.id } })).toBe(1);
        expect(await reasonOf(decideStockActivation(controller, activation.id, approve))).toBe('ERP_STOCK_OUTSTANDING_UNACKNOWLEDGED');
        expect(await reasonOf(decideStockActivation(controller, activation.id, { ...approve, acknowledgedLines: [2] }))).toBe('ERP_STOCK_OUTSTANDING_UNACKNOWLEDGED');
        expect(await reasonOf(decideStockActivation(controller, activation.id, { ...approve, contentHash: 'f'.repeat(64), acknowledgedLines: [1] }))).toBe('ERP_STOCK_CONTENT_DIFFERS');
        expect((await openWindow(w.id)).writer).toBe('EXTERNAL');

        const done = await decideStockActivation(controller, activation.id, { ...approve, acknowledgedLines: [1] });
        expect(done).toMatchObject({ replayed: false, activation: { status: 'APPROVED', outstandingAcknowledged: true } });
        expect((await decideStockActivation(controller, activation.id, { ...approve, acknowledgedLines: [1] })).replayed).toBe(true);
        expect(await stock.balance(w.id, a.id)).toBe('10/4');
        const window = await openWindow(w.id);
        expect(window).toMatchObject({ writer: 'ERP', activationId: activation.id, validFrom: activation.cutoverAt });
        // The old window ends exactly where ERP's begins.
        const closed = await prisma.erpStockAuthority.findFirstOrThrow({ where: { warehouseId: w.id, writer: 'EXTERNAL' } });
        expect(closed.validTo).toEqual(window.validFrom);
        // What was taken over is dispatched like any reservation.
        const held = await prisma.erpStockReservation.findFirstOrThrow({ where: { warehouseId: w.id } });
        expect(held).toMatchObject({ sourceKind: 'ACTIVATION', orderReference: 'Old system list 12' });
        await dispatchErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId: held.id }], commandId: stockCommand() });
        expect(await stock.balance(w.id, a.id)).toBe('6/0');
        expect(await reasonOf(prepareStockActivation(owner, { ...input, commandId: stockCommand() }))).toBe('ERP_STOCK_ALREADY_ACTIVE');
        expect((await listStockActivations(clerk, { warehouseId: w.id })).items).toHaveLength(1);
    });

    it('not before its cutover, not while paused, and a rejected one opens nothing', async () => {
        const w = await stock.externalWarehouse();
        const prepare = (cutoverAt: string) => prepareStockActivation(owner, { warehouseId: w.id, cutoverAt, lines: [], emptyOpening: true, commandId: stockCommand() });
        expect(await reasonOf(prepareStockActivation(owner, { warehouseId: w.id, cutoverAt: ago(1), lines: [], commandId: stockCommand() }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(prepare(ago(200 * 1440)))).toBe('ERP_STOCK_CUTOVER_TOO_EARLY');
        const later = (await prepare(ago(-60))).activation;
        expect(await reasonOf(decideStockActivation(controller, later.id, { decision: 'APPROVE', contentHash: later.contentHash }))).toBe('ERP_STOCK_CUTOVER_NOT_REACHED');
        await decideStockActivation(owner, later.id, { decision: 'REJECT', contentHash: later.contentHash });
        expect(await reasonOf(decideStockActivation(controller, later.id, { decision: 'APPROVE', contentHash: later.contentHash }))).toBe('ERP_STOCK_ALREADY_DECIDED');
        const now = (await prepare(ago(1))).activation;
        mockBrake = false;
        expect(await reasonOf(decideStockActivation(controller, now.id, { decision: 'APPROVE', contentHash: now.contentHash }))).toBe('ERP_STOCK_WRITES_PAUSED');
        expect((await openWindow(w.id)).writer).toBe('EXTERNAL');
        expect((await getStockActivation(clerk, now.id)).status).toBe('PREPARED');
    });

    it('two people approving at once open one window', async () => {
        const item = await stock.item();
        const w = await stock.externalWarehouse();
        const { activation } = await prepareStockActivation(owner, {
            warehouseId: w.id, cutoverAt: ago(5), lines: [{ itemId: item.id, binId: w.a1, quantity: '3' }], commandId: stockCommand(),
        });
        const answers = await Promise.all([1, 2, 3].map(() => decideStockActivation(controller, activation.id, { decision: 'APPROVE', contentHash: activation.contentHash })));
        expect(answers.filter((x) => !x.replayed)).toHaveLength(1);
        expect(await stock.balance(w.id, item.id)).toBe('3/0');
        expect(await prisma.erpStockAuthority.count({ where: { warehouseId: w.id, writer: 'ERP' } })).toBe(1);
    });
});


describe('a warehouse another system keeps', () => {
    it('takes no ERP movement of any kind and reads as external, never as zero', async () => {
        const item = await stock.item();
        const w = await stock.externalWarehouse();
        expect(await reasonOf(receive(w, item.id, '1'))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        const correction = { warehouseId: w.id, reasonCode: 'FOUND' as const, lines: [{ itemId: item.id, binId: w.a1, direction: 'IN' as const, quantity: '1' }], commandId: stockCommand() };
        expect(await reasonOf(prepareStockCorrection(owner, correction))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        expect((await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).warehouses).toMatchObject([
            { label: 'EXTERNAL', source: 'Old system', figures: null },
        ]);
    });

    it('is handed back only when nothing is held, and ERP\'s old figures are never shown again', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const { movement } = await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '1' }], commandId: stockCommand() });
        const authorityId = (await openWindow(w.id)).id;
        await expect(handBackErpStock(clerk, w.id, { authorityId })).rejects.toMatchObject({ status: 403 });
        expect(await reasonOf(handBackErpStock(owner, w.id, { authorityId }))).toBe('ERP_STOCK_HANDBACK_RESERVED');
        await releaseErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId: movement.lines[0].reservationId as string }], commandId: stockCommand() });
        expect(await reasonOf(handBackErpStock(owner, w.id, { authorityId: 'another-window' }))).toBe('ERP_STALE_VERSION');
        mockBrake = false;
        const back = await handBackErpStock(owner, w.id, { authorityId, externalSystem: 'New system' });
        mockBrake = true;
        expect(back.authority).toMatchObject({ writer: 'EXTERNAL', externalSystem: 'New system', validTo: null });
        expect(await reasonOf(handBackErpStock(owner, w.id, { authorityId }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(dispatch(w, item.id, '1'))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        expect((await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).warehouses[0]).toMatchObject({ label: 'EXTERNAL', source: 'New system', figures: null });
        expect((await listErpStockBalances(clerk, { warehouseId: w.id })).items).toEqual([]);

        // Taken over again, the new count replaces what the first window left.
        const { activation } = await prepareStockActivation(owner, {
            warehouseId: w.id, cutoverAt: new Date(back.authority.validFrom.getTime() + 1).toISOString(),
            lines: [{ itemId: item.id, binId: w.b1, quantity: '7' }], commandId: stockCommand(),
        });
        await decideStockActivation(controller, activation.id, { decision: 'APPROVE', contentHash: activation.contentHash });
        expect(await stock.balance(w.id, item.id)).toBe('7/0');
        expect((await listErpStockMovements(clerk, { warehouseId: w.id })).items.map((m) => `${m.kind}:${m.sourceKind}`)).toEqual([
            'OPENING:ACTIVATION', 'CORRECTION:ACTIVATION', 'RELEASE:DIRECT', 'RESERVATION:DIRECT', 'OPENING:ACTIVATION',
        ]);
        expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED' });
    });

    it('a movement of an earlier window is not undone in a later one', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const { movement } = await receive(w, item.id, '4');
        const back = await handBackErpStock(owner, w.id, { authorityId: (await openWindow(w.id)).id });
        const { activation } = await prepareStockActivation(owner, {
            warehouseId: w.id, cutoverAt: new Date(back.authority.validFrom.getTime() + 1).toISOString(),
            lines: [{ itemId: item.id, binId: w.a1, quantity: '4' }], commandId: stockCommand(),
        });
        await decideStockActivation(controller, activation.id, { decision: 'APPROVE', contentHash: activation.contentHash });
        const undo = async () => {
            const { correction } = await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() });
            return decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        };
        expect(await reasonOf(undo())).toBe('ERP_STOCK_NOT_REVERSIBLE');
        expect(await stock.balance(w.id, item.id)).toBe('4/0');
    });
});

describe('a transfer on its way', () => {
    it('keeps its warehouse with ERP until it is received', async () => {
        const item = await stock.item();
        const from = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '3' }]);
        const to = await stock.erpWarehouse();
        const sourceId = 'transfer-1';
        const carry = (kind: 'TRANSFER_OUT' | 'TRANSFER_IN', w: StockWarehouse) => runStockTx(clerk, async (db) => {
            const micro = BigInt(kind === 'TRANSFER_OUT' ? -3_000_000 : 3_000_000);
            return postStockMovementInTx(db, clerk, {
                kind, warehouseId: w.id, occurredAt: new Date(), sourceKind: 'TRANSFER', sourceId, commandId: stockCommand(), commandHash: 'c'.repeat(64),
                lines: [{ itemId: item.id, binId: w.a1, lotId: null, serialId: null, onHandDelta: micro, reservedDelta: BigInt(0), quantityText: '3', unitCode: 'PCS', sourceLineId: 'line-1' }],
            });
        });
        await carry('TRANSFER_OUT', from);
        const authorityId = (await openWindow(from.id)).id;
        expect(await reasonOf(handBackErpStock(owner, from.id, { authorityId }))).toBe('ERP_STOCK_HANDBACK_IN_TRANSIT');
        await carry('TRANSFER_IN', to);
        expect(await reasonOf(handBackErpStock(owner, from.id, { authorityId }))).toBe('resolved');
        expect(await stock.balance(to.id, item.id)).toBe('3/0');
    });
});

describe('a frozen warehouse', () => {
    it('takes an approved correction and nothing else, and reads as confirmed when it was frozen', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const { movement } = await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        const reservations = [{ reservationId: movement.lines[0].reservationId as string }];
        await freeze(w.id);
        const lines = [{ itemId: item.id, quantity: '1' }];
        for (const act of [
            receive(w, item.id, '1'),
            reserveErpStock(clerk, { warehouseId: w.id, lines, commandId: stockCommand() }),
            releaseErpStock(clerk, { warehouseId: w.id, reservations, commandId: stockCommand() }),
            dispatchErpStock(clerk, { warehouseId: w.id, reservations, commandId: stockCommand() }),
            relocateErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, fromBinId: w.a1, toBinId: w.b1, quantity: '1' }], commandId: stockCommand() }),
        ]) {
            expect(await reasonOf(act)).toBe('ERP_WAREHOUSE_FROZEN');
        }
        const read = (await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id })).warehouses[0];
        expect(read.label).toBe('FROZEN');
        expect(read.confirmedAt).not.toBeNull();
        const { correction } = await prepareStockCorrection(owner, {
            warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', supportRef: 'Count sheet 3', commandId: stockCommand(),
            lines: [{ itemId: item.id, binId: w.a1, direction: 'OUT', quantity: '3' }],
        });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        expect(await stock.balance(w.id, item.id)).toBe('7/2');
    });
});

describe('corrections and undoing', () => {
    it('a correction posts only after a second person approves, once', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const { correction } = await prepareStockCorrection(owner, {
            warehouseId: w.id, reasonCode: 'DAMAGE', commandId: stockCommand(), lines: [{ itemId: item.id, binId: w.a1, direction: 'OUT', quantity: '4' }],
        });
        const approve = { decision: 'APPROVE' as const, contentHash: correction.contentHash };
        expect(await stock.balance(w.id, item.id)).toBe('10/0');
        expect(await reasonOf(decideStockCorrection(owner, correction.id, approve))).toBe('ERP_STOCK_SECOND_PERSON');
        await expect(decideStockCorrection(clerk, correction.id, approve)).rejects.toMatchObject({ status: 403 });
        const answers = await Promise.all([1, 2].map(() => decideStockCorrection(controller, correction.id, approve)));
        expect(answers.map((x) => x.replayed).sort()).toEqual([false, true]);
        expect(await stock.balance(w.id, item.id)).toBe('6/0');
        const posted = await getErpStockMovement(clerk, answers[0].correction.movementId as string);
        expect(posted).toMatchObject({ kind: 'CORRECTION', createdByUserId: world.user.owner, approvedByUserId: world.user.controller });

        const rejected = (await prepareStockCorrection(owner, {
            warehouseId: w.id, reasonCode: 'FOUND', commandId: stockCommand(), lines: [{ itemId: item.id, binId: w.a1, direction: 'IN', quantity: '1' }],
        })).correction;
        await decideStockCorrection(controller, rejected.id, { decision: 'REJECT', contentHash: rejected.contentHash });
        expect(await stock.balance(w.id, item.id)).toBe('6/0');
        expect((await listStockCorrections(clerk, { warehouseId: w.id })).items.map((c) => c.status)).toEqual(['REJECTED', 'APPROVED']);
    });

    it('never takes held stock, and an unattended key prepares or approves nothing', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5' }]);
        await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '4' }], commandId: stockCommand() });
        const input = { warehouseId: w.id, reasonCode: 'DAMAGE' as const, lines: [{ itemId: item.id, binId: w.a1, direction: 'OUT' as const, quantity: '2' }] };
        await expect(prepareStockCorrection({ ...owner, apiKeyId: 'key-1' }, { ...input, commandId: stockCommand() })).rejects.toMatchObject({ status: 403 });
        const { correction } = await prepareStockCorrection(owner, { ...input, commandId: stockCommand() });
        const approve = { decision: 'APPROVE' as const, contentHash: correction.contentHash };
        await expect(decideStockCorrection({ ...controller, apiKeyId: 'key-1' }, correction.id, approve)).rejects.toMatchObject({ status: 403 });
        expect(await reasonOf(decideStockCorrection(controller, correction.id, approve))).toBe('ERP_STOCK_INSUFFICIENT');
        // A refused approval leaves the correction waiting, not approved and unposted.
        expect(await prisma.erpStockCorrection.findUniqueOrThrow({ where: { id: correction.id } })).toMatchObject({ status: 'PREPARED', movementId: null });
    });

    it('a receipt is undone once, never twice', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const { movement } = await receive(w, item.id, '6');
        // Both prepared before either is approved, so the second meets the first's result.
        const [one, two] = [await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() }), await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() })];
        const answers = await Promise.all([one, two].map(({ correction }) => reasonOf(decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash }))));
        expect(answers.sort()).toEqual(['ERP_STOCK_ALREADY_REVERSED', 'resolved']);
        expect(await reasonOf(prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() }))).toBe('ERP_STOCK_ALREADY_REVERSED');
        expect(await stock.balance(w.id, item.id)).toBe('0/0');
        const read = await getErpStockMovement(clerk, movement.id);
        const undoing = await getErpStockMovement(clerk, read.reversedByMovementId as string);
        expect(undoing).toMatchObject({ kind: 'CORRECTION', reversesMovementId: movement.id, lines: [{ onHandDelta: '-6', reversesLineId: movement.lines[0].id }] });
        // An undoing is not itself undone: stock that comes back is received again.
        expect(await reasonOf(prepareStockReversal(owner, { movementId: undoing.id, commandId: stockCommand() }))).toBe('ERP_STOCK_NOT_REVERSIBLE');
    });

    it('a receipt whose stock has already left is not undone', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse();
        const { movement } = await receive(w, item.id, '6');
        await dispatch(w, item.id, '1');
        const { correction } = await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() });
        expect(await reasonOf(decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash }))).toBe('ERP_STOCK_INSUFFICIENT');
        expect(await stock.balance(w.id, item.id)).toBe('5/0');
    });

    it('an undone dispatch of a reservation comes back as free stock', async () => {
        const item = await stock.item('LOT', { expiry: true });
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '5', lotCode: 'L1', expiryDay: stockDayOf(new Date(Date.now() + 86_400_000 * 9)) }]);
        const held = await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, quantity: '2' }], commandId: stockCommand() });
        const { movement } = await dispatchErpStock(clerk, { warehouseId: w.id, reservations: [{ reservationId: held.movement.lines[0].reservationId as string }], commandId: stockCommand() });
        const { correction } = await prepareStockReversal(owner, { movementId: movement.id, commandId: stockCommand() });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        expect(await stock.balance(w.id, item.id)).toBe('5/0');
        expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED' });
    });
});
