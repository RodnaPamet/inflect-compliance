/**
 * What the database itself holds about ERP stock (Inflect Business P25.2a),
 * asked with raw writes as `app_user` in the workspace's own context, so
 * nothing here passes through a usecase's checks.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { balanceKeyOf, stockDayOf } from '@/lib/erp/stock';
import { setErpItemStockRule } from '@/app-layer/usecases/erp/stock-items';
import { postStockMovementInTx, runStockTx } from '@/app-layer/usecases/erp/stock-journal';
import { decideStockCorrection, prepareStockCorrection, prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { decideStockActivation, handBackErpStock, prepareStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { dispatchErpStock, receiveErpStock, relocateErpStock, releaseErpStock, reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { listErpStockBalances, reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';
import { updateErpBin } from '@/app-layer/usecases/erp/warehouses';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstg');
const { T1, T2 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let w: StockWarehouse;
let item: StockItemRecord;

const as = <T>(work: (db: PrismaTx) => Promise<T>, ctx = clerk): Promise<T> => runInTenantContext(ctx, work);
const nextNumber = async (): Promise<number> =>
    ((await prisma.erpStockMovement.aggregate({ where: { tenantId: T1 }, _max: { movementNumber: true } }))._max.movementNumber ?? 0) + 1;

type MovementData = Parameters<PrismaTx['erpStockMovement']['create']>[0]['data'];
type LineData = NonNullable<Parameters<PrismaTx['erpStockMovementLine']['createMany']>[0]>['data'];

/** A direct receipt of one piece, as the writer would write it, with some of it changed. */
async function forge(change: Record<string, unknown> = {}, line: Record<string, unknown> = {}, lines = 1, before?: (db: PrismaTx, id: string) => Promise<unknown>): Promise<void> {
    const id = randomUUID();
    const movementNumber = await nextNumber();
    const place = { warehouseId: w.id, binId: w.a1, itemId: item.id, lotId: null, serialId: null };
    await as(async (db) => {
        await before?.(db, id);
        await db.erpStockMovement.create({
            data: {
                id, tenantId: T1, movementNumber, kind: 'RECEIPT', warehouseId: w.id, warehouseCode: '', occurredAt: new Date(), sourceKind: 'DIRECT',
                lineCount: 1, commandId: stockCommand(), commandHash: 'a'.repeat(64), createdByUserId: clerk.userId, ...change,
            } as MovementData,
        });
        await db.erpStockMovementLine.createMany({
            data: Array.from({ length: lines }, (_, i) => ({
                tenantId: T1, movementId: id, lineNo: i + 1, kind: change.kind ?? 'RECEIPT', itemSku: '', binCode: '', balanceKey: balanceKeyOf(place),
                onHandDelta: '1', reservedDelta: '0', quantityText: '1', unitCode: 'PCS', ...place, ...line,
            })) as LineData,
        });
    });
}

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    owner = await world.ctxOf(T1, 'owner');
    controller = await world.ctxOf(T1, 'controller');
    clerk = await world.ctxOf(T1, 'clerk');
    item = await stock.item();
    w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
}, 60_000);

afterAll(async () => {
    await world.tearDown(stockTables(prisma));
    await prisma.$disconnect();
}, 60_000);

describe('a raw write', () => {
    it('changes or removes no movement, line, lot or cost event', async () => {
        const where = { where: { tenantId: T1 } };
        for (const act of [
            as((db) => db.erpStockMovement.updateMany({ ...where, data: { lineCount: 2 } })),
            as((db) => db.erpStockMovementLine.updateMany({ ...where, data: { onHandDelta: '99' } })),
            as((db) => db.erpCostEvent.updateMany({ ...where, data: { quantity: '99' } })),
            as((db) => db.erpStockLot.updateMany({ ...where, data: { lotCode: 'X' } })),
            as((db) => db.erpStockMovement.deleteMany(where)),
            as((db) => db.erpStockMovementLine.deleteMany(where)),
            as((db) => db.erpStockBalance.deleteMany(where)),
            as((db) => db.erpStockReservation.deleteMany(where)),
            as((db) => db.erpStockSerial.deleteMany(where)),
            as((db) => db.erpStockLot.deleteMany(where)),
            as((db) => db.erpCostEvent.deleteMany(where)),
            as((db) => db.erpStockActivation.deleteMany(where)),
            as((db) => db.erpStockCorrection.deleteMany(where)),
        ]) {
            await expect(act).rejects.toThrow(/permission denied/);
        }
        // The owning client meets the trigger instead.
        const movement = await prisma.erpStockMovement.findFirstOrThrow({ where: { tenantId: T1 } });
        await expect(prisma.erpStockMovement.update({ where: { id: movement.id }, data: { orderReference: 'x' } })).rejects.toThrow(/ERP_STOCK_FIXED/);
        await expect(prisma.erpStockMovementLine.updateMany({ where: { movementId: movement.id }, data: { onHandDelta: '99' } })).rejects.toThrow(/ERP_STOCK_FIXED/);
    });

    it('moves no balance, reservation, serial receipt or cost event of its own', async () => {
        const balance = await prisma.erpStockBalance.findFirstOrThrow({ where: { tenantId: T1, itemId: item.id } });
        const serialItem = await stock.item('SERIAL');
        const place = { warehouseId: w.id, binId: w.b1, itemId: item.id, lotId: null, serialId: null };
        const line = await prisma.erpStockMovementLine.findFirstOrThrow({ where: { tenantId: T1 } });
        const serial = await as((db) => db.erpStockSerial.create({ data: { tenantId: T1, itemId: serialItem.id, serialCode: 'S-RAW' } }));
        for (const act of [
            as((db) => db.erpStockBalance.update({ where: { id: balance.id }, data: { onHand: '99' } })),
            as((db) => db.erpStockBalance.create({ data: { tenantId: T1, balanceKey: balanceKeyOf(place), ...place, onHand: '5', reserved: '0', lastMovementAt: new Date() } })),
            as((db) => db.erpStockReservation.create({ data: { tenantId: T1, sourceKind: 'DIRECT', sourceId: 'x', movementLineId: line.id, balanceKey: balance.balanceKey, ...place, binId: w.a1, quantity: '1', createdByUserId: clerk.userId } })),
            as((db) => db.erpCostEvent.create({ data: { tenantId: T1, movementLineId: line.id, kind: 'RECEIPT', itemId: item.id, warehouseId: w.id, quantity: '1', occurredAt: new Date() } })),
            as((db) => db.erpStockSerial.update({ where: { id: serial.id }, data: { receivedLineId: line.id } })),
            as((db) => db.erpStockSerial.create({ data: { tenantId: T1, itemId: serialItem.id, serialCode: 'S-RAW-2', receivedLineId: line.id } })),
        ]) {
            await expect(act).rejects.toThrow(/ERP_STOCK_DERIVED/);
        }
        await expect(as((db) => db.erpStockSerial.update({ where: { id: serial.id }, data: { serialCode: 'S-OTHER' } }))).rejects.toThrow(/ERP_STOCK_FIXED/);
        expect(await stock.balance(w.id, item.id)).toBe('10/0');
    });

    it('is refused where a movement breaks a rule the usecases hold', async () => {
        const external = await stock.externalWarehouse();
        const other = await stock.item('LOT');
        const place = { warehouseId: external.id, binId: external.a1 };
        const cases: Array<[Promise<void>, RegExp]> = [
            [forge({ kind: 'DISPATCH' }, { onHandDelta: '-11', quantityText: '11' }), /ERP_STOCK_INSUFFICIENT/],
            [forge({ warehouseId: external.id }, place), /ERP_STOCK_WRITER_EXTERNAL/],
            [forge({ occurredAt: new Date(Date.now() - 7_200_000) }), /ERP_STOCK_BEFORE_CUTOVER/],
            [forge({ occurredAt: new Date(Date.now() + 3_600_000) }), /ERP_STOCK_MOVEMENT_INVALID/],
            [forge({ lineCount: 2 }), /ERP_STOCK_INCOMPLETE/],
            [forge({}, {}, 2), /ERP_STOCK_FIXED/],
            [forge({}, { binId: external.a1 }), /ERP_STOCK_MOVEMENT_INVALID/],
            [forge({}, { quantityText: '2' }), /ERP_STOCK_QUANTITY/],
            [forge({}, { onHandDelta: '0.5', quantityText: '0.5' }), /ERP_STOCK_QUANTITY/],
            [forge({}, { itemId: other.id }), /ERP_STOCK_TRACKING/],
            [forge({ kind: 'DISPATCH' }, { onHandDelta: '-1', binId: w.quarantine }), /ERP_STOCK_QUARANTINED/],
            [forge({ kind: 'RELEASE' }, { onHandDelta: '0', reservedDelta: '-1', reservationId: 'none' }), /ERP_STOCK_RESERVATION_INVALID/],
            [forge({ kind: 'RELOCATION' }, { onHandDelta: '-1' }), /ERP_STOCK_INCOMPLETE/],
            // A correction and an opening name what somebody else approved.
            [forge({ kind: 'CORRECTION', sourceKind: 'CORRECTION', sourceId: 'none', approvedByUserId: owner.userId }), /ERP_STOCK_NOT_APPROVED/],
            [forge({ kind: 'OPENING', sourceKind: 'ACTIVATION', sourceId: 'none', approvedByUserId: owner.userId }), /ERP_STOCK_NOT_APPROVED/],
            [forge({ kind: 'CORRECTION', sourceKind: 'CORRECTION', sourceId: 'none' }), /ErpStockMovement_shape|ERP_STOCK_NOT_APPROVED/],
        ];
        for (const [act, refusal] of cases) await expect(act).rejects.toThrow(refusal);
        // The forgery is a sound movement otherwise: unchanged, it is written.
        await forge();
        expect(await stock.balance(w.id, item.id)).toBe('11/0');
        await expect(forge({ movementNumber: (await nextNumber()) + 4 })).rejects.toThrow(/ERP_STOCK_NUMBER/);
    });

    it('takes no expired lot out, though a receipt may put one down', async () => {
        const dated = await stock.item('LOT', { expiry: true });
        const yesterday = stockDayOf(new Date(Date.now() - 86_400_000));
        const { movement } = await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: dated.id, binId: w.a1, quantity: '2', lotCode: 'OLD', expiryDay: yesterday }], commandId: stockCommand() });
        expect(movement.lines).toHaveLength(1);
        const lotId = (await prisma.erpStockLot.findFirstOrThrow({ where: { itemId: dated.id } })).id;
        await expect(forge({ kind: 'DISPATCH' }, { onHandDelta: '-1', itemId: dated.id, lotId, lotCode: 'OLD' })).rejects.toThrow(/ERP_STOCK_LOT_EXPIRED/);
        expect(await stock.balance(w.id, dated.id)).toBe('2/0');
    });

    it('takes no more from a balance than it has, however the check is reached', async () => {
        // Asked at the writer, below every usecase, and again as a bare CHECK.
        const line = { itemId: item.id, binId: w.a1, lotId: null, serialId: null, onHandDelta: BigInt(-12_000_000), reservedDelta: BigInt(0), quantityText: '12', unitCode: 'PCS' };
        const post = runStockTx(clerk, (db) => postStockMovementInTx(db, clerk, {
            kind: 'DISPATCH', warehouseId: w.id, occurredAt: new Date(), sourceKind: 'DIRECT', sourceId: null, commandId: stockCommand(), commandHash: 'b'.repeat(64), lines: [line],
        }));
        expect(await reasonOf(post)).toBe('ERP_STOCK_INSUFFICIENT');
        const shape = await prisma.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'ErpStockBalance_shape'`);
        expect(shape[0].def).toContain('reserved <= "onHand"');
    });

    it('uses no more of a reservation than it holds, though the balance holds more', async () => {
        const held = await stock.item();
        await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: held.id, binId: w.a1, quantity: '9' }], commandId: stockCommand() });
        const place = { warehouseId: w.id, itemId: held.id };
        for (const quantity of ['3', '4']) await reserveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: held.id, quantity }], commandId: stockCommand() });
        const first = await prisma.erpStockReservation.findFirstOrThrow({ where: { ...place, quantity: '3' } });
        const line = { ...place, balanceKey: first.balanceKey, reservationId: first.id, onHandDelta: '0', reservedDelta: '-4', quantityText: '4' };
        await expect(forge({ kind: 'RELEASE' }, line)).rejects.toThrow(/ERP_STOCK_RESERVATION_SPENT/);
        expect(await stock.balance(w.id, held.id)).toBe('9/7');
        // And a warehouse holding a reservation is not handed back.
        await expect(as((db) => db.erpStockAuthority.updateMany({ where: { warehouseId: w.id, validTo: null }, data: { validTo: new Date() } }), controller))
            .rejects.toThrow(/ERP_STOCK_HANDBACK_RESERVED/);
    });

    it('decides nothing alone: a decision is made once, by another person, with its movement', async () => {
        const { correction } = await prepareStockCorrection(owner, {
            warehouseId: w.id, reasonCode: 'FOUND', commandId: stockCommand(), lines: [{ itemId: item.id, binId: w.a1, direction: 'IN', quantity: '1' }],
        });
        const set = (data: Record<string, unknown>) => as((db) => db.erpStockCorrection.updateMany({ where: { id: correction.id }, data }), controller);
        const approved = { status: 'APPROVED' as const, decidedAt: new Date(), movementId: randomUUID(), version: 2 };
        await expect(set({ ...approved, decidedByUserId: owner.userId })).rejects.toThrow(/ErpStockCorrection_shape/);
        await expect(set({ ...approved, decidedByUserId: controller.userId })).rejects.toThrow(/ERP_STOCK_INCOMPLETE/);
        await expect(set({ linesJson: [], version: 2 })).rejects.toThrow(/ERP_STOCK_DECISION_FIXED/);
        // Approved for one piece, and five posted with it.
        const row = await prisma.erpStockCorrection.findUniqueOrThrow({ where: { id: correction.id } });
        const post = {
            kind: 'CORRECTION', sourceKind: 'CORRECTION', sourceId: row.id, occurredAt: row.occurredAt, createdByUserId: owner.userId, approvedByUserId: controller.userId,
        };
        await expect(forge(post, { onHandDelta: '5', quantityText: '5' }, 1, (db, movementId) =>
            db.erpStockCorrection.updateMany({ where: { id: row.id }, data: { ...approved, movementId, decidedByUserId: controller.userId } as never })))
            .rejects.toThrow(/a line moves what was approved/);
        await decideStockCorrection(controller, correction.id, { decision: 'REJECT', contentHash: correction.contentHash });
        await expect(set({ ...approved, version: 3, decidedByUserId: controller.userId })).rejects.toThrow(/ERP_STOCK_DECISION_FIXED/);

        const external = await stock.externalWarehouse();
        const { activation } = await prepareStockActivation(owner, {
            warehouseId: external.id, cutoverAt: new Date(Date.now() - 60_000).toISOString(), externalOutstandingRef: 'List 3', commandId: stockCommand(),
            lines: [{ itemId: item.id, binId: external.a1, quantity: '3', externalReserved: '2' }],
        });
        const approve = (data: Record<string, unknown>) => as((db) => db.erpStockActivation.updateMany({
            where: { id: activation.id }, data: { ...approved, decidedByUserId: controller.userId, ...data },
        }), controller);
        await expect(approve({ reservationMovementId: randomUUID() })).rejects.toThrow(/ERP_STOCK_OUTSTANDING/);
        await expect(approve({ outstandingAcknowledged: true })).rejects.toThrow(/ERP_STOCK_OUTSTANDING/);
        await expect(approve({ outstandingAcknowledged: true, reservationMovementId: randomUUID() })).rejects.toThrow(/ERP_STOCK_INCOMPLETE/);
        // An ERP window is opened by an approved activation and by nothing else.
        await expect(as((db) => db.erpStockAuthority.create({ data: { tenantId: T1, warehouseId: external.id, writer: 'ERP', validFrom: new Date(), activationId: activation.id } }), controller))
            .rejects.toThrow(/ERP_STOCK_AUTHORITY_ACTIVATION/);
    });

    it('writes nothing in another workspace', async () => {
        const stranger = await world.ctxOf(T2, 'owner2');
        for (const count of [
            (db: PrismaTx) => db.erpStockMovement.count(),
            (db: PrismaTx) => db.erpStockMovementLine.count(),
            (db: PrismaTx) => db.erpStockBalance.count(),
            (db: PrismaTx) => db.erpStockReservation.count(),
            (db: PrismaTx) => db.erpStockLot.count(),
            (db: PrismaTx) => db.erpStockSerial.count(),
            (db: PrismaTx) => db.erpStockActivation.count(),
            (db: PrismaTx) => db.erpStockCorrection.count(),
            (db: PrismaTx) => db.erpCostEvent.count(),
        ]) {
            expect(await as(count)).toBeGreaterThan(0);
            expect(await as(count, stranger)).toBe(0);
        }
        await expect(reconcileWarehouse(stranger, w.id)).rejects.toMatchObject({ status: 404 });
        await expect(as((db) => db.erpStockSerial.create({ data: { tenantId: T1, itemId: item.id, serialCode: 'FOREIGN' } }), stranger)).rejects.toThrow(/row-level security/);
        await expect(receiveErpStock(stranger, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.a1, quantity: '1' }], commandId: stockCommand() })).rejects.toMatchObject({ status: 404 });
    });
});

describe('what stock holds still', () => {
    it('an item keeps its tracking once it has moved, and a bin holding stock stays in use', async () => {
        const fresh = await stock.item('LOT');
        const rule = await prisma.erpItemStockRule.findFirstOrThrow({ where: { itemId: fresh.id } });
        const track = (tracking: 'LOT' | 'SERIAL', version: number) => as((db) => db.erpItemStockRule.update({ where: { id: rule.id }, data: { tracking, version } }), owner);
        await track('SERIAL', 2);
        await track('LOT', 3);
        const { movement } = await receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: fresh.id, binId: w.b1, quantity: '2', lotCode: 'K1' }], commandId: stockCommand() });
        expect(movement.lines[0].lotCode).toBe('K1');
        await expect(track('SERIAL', 4)).rejects.toThrow(/ERP_ITEM_TRACKING_FIXED/);
        expect(await reasonOf(setErpItemStockRule(owner, fresh.id, { expectedVersion: 3, tracking: 'SERIAL' }))).toBe('ERP_ITEM_TRACKING_FIXED');
        // An item that moved without a rule is untracked for good.
        await expect(as((db) => db.erpItemStockRule.create({ data: { tenantId: T1, itemId: item.id, tracking: 'SERIAL' } }), owner)).rejects.toThrow(/ERP_ITEM_TRACKING_FIXED/);

        const retire = (version: number) => as((db) => db.erpBin.update({ where: { id: w.b1 }, data: { active: false, version } }), owner);
        await expect(retire(2)).rejects.toThrow(/ERP_BIN_HOLDS_STOCK/);
        expect(await reasonOf(updateErpBin(owner, w.b1, { expectedVersion: 1, active: false }))).toBe('ERP_BIN_HOLDS_STOCK');
        await relocateErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: fresh.id, fromBinId: w.b1, toBinId: w.a1, quantity: '2', lotCode: 'K1' }], commandId: stockCommand() });
        await retire(2);
        expect(await reasonOf(receiveErpStock(clerk, { warehouseId: w.id, lines: [{ itemId: item.id, binId: w.b1, quantity: '1' }], commandId: stockCommand() }))).toBe('ERP_BIN_INACTIVE');
    });
});

describe('who may move stock', () => {
    it('a reader and an auditor read, and change nothing', async () => {
        const line = { itemId: item.id, quantity: '1' };
        const authority = await prisma.erpStockAuthority.findFirstOrThrow({ where: { warehouseId: w.id, writer: 'ERP' } });
        const movement = await prisma.erpStockMovement.findFirstOrThrow({ where: { tenantId: T1, kind: 'RECEIPT' } });
        for (const person of ['reader', 'auditor'] as const) {
            const ctx = await world.ctxOf(T1, person);
            expect((await listErpStockBalances(ctx, { warehouseId: w.id })).items.length).toBeGreaterThan(0);
            const base = { warehouseId: w.id, commandId: stockCommand() };
            for (const act of [
                receiveErpStock(ctx, { ...base, lines: [{ ...line, binId: w.a1 }] }),
                reserveErpStock(ctx, { ...base, lines: [line] }),
                releaseErpStock(ctx, { ...base, reservations: [{ reservationId: 'x' }] }),
                dispatchErpStock(ctx, { ...base, lines: [line] }),
                relocateErpStock(ctx, { ...base, lines: [{ ...line, fromBinId: w.a1, toBinId: w.quarantine }] }),
                prepareStockCorrection(ctx, { ...base, reasonCode: 'FOUND', lines: [{ ...line, binId: w.a1, direction: 'IN' }] }),
                prepareStockReversal(ctx, { movementId: movement.id, commandId: base.commandId }),
                prepareStockActivation(ctx, { ...base, cutoverAt: new Date().toISOString(), lines: [], emptyOpening: true }),
                decideStockActivation(ctx, 'x', { decision: 'APPROVE', contentHash: 'a'.repeat(64) }),
                decideStockCorrection(ctx, 'x', { decision: 'APPROVE', contentHash: 'a'.repeat(64) }),
                handBackErpStock(ctx, w.id, { authorityId: authority.id }),
            ]) {
                await expect(act).rejects.toMatchObject({ status: 403 });
            }
        }
        expect(await reconcileWarehouse(clerk, w.id)).toMatchObject({ state: 'RECONCILED' });
    });
});
