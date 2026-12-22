/**
 * What the database itself holds about transfers, missing units and a freeze
 * (Inflect Business P25.2b), asked with raw writes as `app_user` in the
 * workspace's own context, so nothing here passes through a usecase's checks.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { balanceKeyOf } from '@/lib/erp/stock';
import { dispatchErpStockTransfer, receiveErpStockTransfer, type StockTransferAnswer } from '@/app-layer/usecases/erp/stock-transfers';
import { reportMissingStock } from '@/app-layer/usecases/erp/stock-exceptions';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpsxg');
const { T1, T2 } = world;
let stock: StockWorld;
let controller: RequestContext;
let clerk: RequestContext;
let item: StockItemRecord;
let a: StockWarehouse;
let b: StockWarehouse;
let sent: StockTransferAnswer;

const as = <T>(work: (db: PrismaTx) => Promise<T>, ctx = clerk): Promise<T> => runInTenantContext(ctx, work);
const next = async (table: 'movement' | 'transfer' | 'exception'): Promise<number> => {
    const where = { tenantId: T1 };
    if (table === 'movement') return ((await prisma.erpStockMovement.aggregate({ where, _max: { movementNumber: true } }))._max.movementNumber ?? 0) + 1;
    if (table === 'transfer') return ((await prisma.erpStockTransfer.aggregate({ where, _max: { transferNumber: true } }))._max.transferNumber ?? 0) + 1;
    return ((await prisma.erpStockException.aggregate({ where, _max: { exceptionNumber: true } }))._max.exceptionNumber ?? 0) + 1;
};

type MovementData = Parameters<PrismaTx['erpStockMovement']['create']>[0]['data'];
type LineData = Parameters<PrismaTx['erpStockMovementLine']['create']>[0]['data'];
type TransferData = Parameters<PrismaTx['erpStockTransfer']['create']>[0]['data'];
type TransferLineData = Parameters<PrismaTx['erpStockTransferLine']['create']>[0]['data'];
type ExceptionData = Parameters<PrismaTx['erpStockException']['create']>[0]['data'];

/** A receipt of one piece of `sent`, as the writer would write it, with some of it changed. */
async function forgeArrival(change: Record<string, unknown> = {}, line: Record<string, unknown> = {}, before?: (db: PrismaTx, id: string) => Promise<unknown>): Promise<void> {
    const id = randomUUID();
    const movementNumber = await next('movement');
    const kind = change.kind ?? 'TRANSFER_IN';
    const place = { warehouseId: String(change.warehouseId ?? b.id), binId: String(line.binId ?? b.a1), itemId: String(line.itemId ?? item.id), lotId: null, serialId: null };
    await as(async (db) => {
        await before?.(db, id);
        await db.erpStockMovement.create({
            data: {
                id, tenantId: T1, movementNumber, kind, warehouseId: place.warehouseId, warehouseCode: '', occurredAt: new Date(), sourceKind: 'TRANSFER',
                sourceId: sent.transfer.id, lineCount: 1, commandId: stockCommand(), commandHash: 'a'.repeat(64), createdByUserId: clerk.userId, ...change,
            } as MovementData,
        });
        await db.erpStockMovementLine.create({
            data: {
                tenantId: T1, movementId: id, lineNo: 1, kind, itemSku: '', binCode: '', balanceKey: balanceKeyOf(place), onHandDelta: '1', reservedDelta: '0',
                quantityText: '1', unitCode: 'PCS', sourceLineId: sent.transfer.lines[0].id, ...place, ...line,
            } as LineData,
        });
    });
}

/** A transfer of one piece with no dispatch behind it. */
async function forgeTransfer(change: Record<string, unknown> = {}, line: Record<string, unknown> | null = {}): Promise<void> {
    const transferNumber = await next('transfer');
    await as(async (db) => {
        const { id } = await db.erpStockTransfer.create({
            data: {
                tenantId: T1, transferNumber, fromWarehouseId: a.id, fromWarehouseCode: '', toWarehouseId: b.id, toWarehouseCode: '', dispatchMovementId: randomUUID(),
                dispatchedAt: new Date(), lineCount: 1, createdByUserId: clerk.userId, ...change,
            } as TransferData,
        });
        if (line) {
            await db.erpStockTransferLine.create({
                data: { tenantId: T1, transferId: id, lineNo: 1, itemId: item.id, itemSku: '', unitCode: 'PCS', sent: '1', ...line } as TransferLineData,
            });
        }
    });
}

async function forgeException(change: Record<string, unknown> = {}): Promise<void> {
    const exceptionNumber = await next('exception');
    await as((db) => db.erpStockException.create({
        data: {
            tenantId: T1, exceptionNumber, kind: 'TRANSFER_MISSING', transferId: sent.transfer.id, transferLineId: sent.transfer.lines[0].id, warehouseId: '',
            warehouseCode: '', itemId: '', itemSku: '', unitCode: '', quantity: '1', reportedByUserId: clerk.userId, commandId: stockCommand(),
            commandHash: 'a'.repeat(64), ...change,
        } as ExceptionData,
    }));
}

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    controller = await world.ctxOf(T1, 'controller');
    clerk = await world.ctxOf(T1, 'clerk');
    item = await stock.item();
    a = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '100' }]);
    b = await stock.erpWarehouse();
}, 60_000);

/** Four on the way: one arrived, one reported missing, two free to arrive. */
beforeEach(async () => {
    sent = await dispatchErpStockTransfer(clerk, { fromWarehouseId: a.id, toWarehouseId: b.id, lines: [{ itemId: item.id, quantity: '4' }], commandId: stockCommand() });
    const transferLineId = sent.transfer.lines[0].id;
    await receiveErpStockTransfer(clerk, sent.transfer.id, { lines: [{ transferLineId, binId: b.a1, quantity: '1' }], commandId: stockCommand() });
    await reportMissingStock(clerk, { transferId: sent.transfer.id, transferLineId, quantity: '1', commandId: stockCommand() });
});

afterAll(async () => {
    await world.tearDown(stockTables(prisma));
    await prisma.$disconnect();
}, 60_000);

describe('a raw write', () => {
    it('removes nothing and moves no transfer of its own', async () => {
        const where = { where: { tenantId: T1 } };
        for (const act of [
            () => as((db) => db.erpStockTransfer.deleteMany(where)), () => as((db) => db.erpStockTransferLine.deleteMany(where)), () => as((db) => db.erpStockException.deleteMany(where)),
        ]) await expect(act()).rejects.toThrow(/permission denied/);
        const own = { where: { id: sent.transfer.id } };
        for (const act of [
            () => as((db) => db.erpStockTransfer.update({ ...own, data: { status: 'COMPLETED', completedAt: new Date(), version: { increment: 1 } } })),
            () => as((db) => db.erpStockTransfer.update({ ...own, data: { toWarehouseId: a.id } })),
            () => as((db) => db.erpStockTransferLine.updateMany({ where: { transferId: sent.transfer.id }, data: { received: '4' } })),
            () => as((db) => db.erpStockTransferLine.updateMany({ where: { transferId: sent.transfer.id }, data: { sent: '1' } })),
        ]) await expect(act()).rejects.toThrow(/ERP_STOCK_DERIVED/);
    });

    it('receives no more than is on its way, where it was sent, after it was sent', async () => {
        const other = await stock.item();
        const third = await stock.erpWarehouse();
        const cases: Array<[() => Promise<void>, RegExp]> = [
            // Two are free; the third is missing and the fourth arrived.
            [() => forgeArrival({}, { onHandDelta: '3', quantityText: '3' }), /ERP_STOCK_TRANSFER_EXCEEDED/],
            [() => forgeArrival({ warehouseId: third.id }, { binId: third.a1 }), /arrives where it was sent/],
            [() => forgeArrival({ warehouseId: a.id }, { binId: a.a1 }), /arrives where it was sent/],
            [() => forgeArrival({ occurredAt: new Date(Date.now() - 1_800_000) }), /ERP_STOCK_TRANSFER_BEFORE_DISPATCH/],
            [() => forgeArrival({}, { itemId: other.id }), /what moves is what the transfer line names/],
            [() => forgeArrival({}, { sourceLineId: null }), /what moves is what the transfer line names/],
            [() => forgeArrival({ sourceId: 'none' }), /names its transfer/],
            [() => forgeArrival({ kind: 'TRANSFER_OUT', warehouseId: a.id }, { binId: a.a1, onHandDelta: '-1' }), /dispatched once/],
        ];
        for (const [act, refusal] of cases) await expect(act()).rejects.toThrow(refusal);
        await forgeArrival();
        const line = await prisma.erpStockTransferLine.findFirstOrThrow({ where: { transferId: sent.transfer.id } });
        expect(String(line.received)).toBe('2');
    });

    it('sends nothing that was not taken out of the source', async () => {
        const external = await stock.externalWarehouse();
        const ahead = (await next('transfer')) + 3;
        const cases: Array<[() => Promise<void>, RegExp]> = [
            [() => forgeTransfer(), /sends what its dispatch took out/],
            [() => forgeTransfer({}, null), /sends what its dispatch took out/],
            [() => forgeTransfer({ dispatchMovementId: sent.movement.id }), /Unique constraint/],
            [() => forgeTransfer({}, { received: '1' }), /begins with nothing received/],
            [() => forgeTransfer({}, { lineNo: 2 }), /names how many lines it has/],
            [() => forgeTransfer({ toWarehouseId: external.id }), /ERP_STOCK_WRITER_EXTERNAL/],
            [() => forgeTransfer({ toWarehouseId: a.id }), /ERP_STOCK_TRANSFER_INVALID|ErpStockTransfer_shape/],
            [() => forgeTransfer({ status: 'COMPLETED', completedAt: new Date() }), /begins in transit/],
            [() => forgeTransfer({ transferNumber: ahead }), /ERP_STOCK_NUMBER/],
        ];
        for (const [act, refusal] of cases) await expect(act()).rejects.toThrow(refusal);
    });

    it('reports no more than is on its way, and resolves nothing without the units', async () => {
        const ahead = (await next('exception')) + 3;
        const cases: Array<[() => Promise<void>, RegExp]> = [
            [() => forgeException({ quantity: '3' }), /ERP_STOCK_TRANSFER_EXCEEDED/],
            [() => forgeException({ transferLineId: 'none' }), /names a line of its transfer/],
            [() => forgeException({ state: 'RESOLVED', outcome: 'FOUND', resolvedByUserId: clerk.userId, resolvedAt: new Date(), movementId: randomUUID() }), /begins open/],
            [() => forgeException({ exceptionNumber: ahead }), /ERP_STOCK_NUMBER/],
        ];
        for (const [act, refusal] of cases) await expect(act()).rejects.toThrow(refusal);

        const { id } = await prisma.erpStockException.findFirstOrThrow({ where: { transferId: sent.transfer.id } });
        const resolved = { state: 'RESOLVED', outcome: 'FOUND', resolvedByUserId: controller.userId, resolvedAt: new Date(), movementId: randomUUID(), version: 2 };
        const set = (db: PrismaTx, data: Record<string, unknown>) => db.erpStockException.updateMany({ where: { id }, data: data as never });
        await expect(as((db) => set(db, resolved))).rejects.toThrow(/posts the units it names/);
        await expect(as((db) => set(db, { quantity: '2', version: 2 }))).rejects.toThrow(/ERP_STOCK_FIXED/);
        // Written off by whoever reported it, or with no approved correction behind it.
        const writtenOff = { ...resolved, outcome: 'WRITTEN_OFF', correctionId: 'none' };
        await expect(as((db) => set(db, { ...writtenOff, resolvedByUserId: clerk.userId }))).rejects.toThrow(/ErpStockException_shape/);
        await expect(as((db) => set(db, { ...writtenOff, correctionId: null }))).rejects.toThrow(/ErpStockException_shape/);
        await expect(forgeArrival({}, {}, (db, movementId) => set(db, { ...writtenOff, movementId }))).rejects.toThrow(/takes the arrived units out again/);
        // Found, and more units than were missing; returned, and to the wrong warehouse.
        await expect(forgeArrival({}, { onHandDelta: '2', quantityText: '2' }, (db, movementId) => set(db, { ...resolved, movementId }))).rejects.toThrow(/moves the units that were missing/);
        await expect(forgeArrival({}, {}, (db, movementId) => set(db, { ...resolved, outcome: 'RETURNED_TO_SOURCE', movementId }))).rejects.toThrow(/moves the units that were missing/);
        await forgeArrival({}, {}, (db, movementId) => set(db, { ...resolved, movementId }));
        await expect(as((db) => set(db, { ...resolved, version: 3 }))).rejects.toThrow(/ERP_STOCK_EXCEPTION_RESOLVED/);
    });

    it('lifts no freeze alone, unrecorded, or on a warehouse that does not add up', async () => {
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '3' }]);
        const set = (data: Record<string, unknown>) => as((db) => db.erpWarehouse.updateMany({ where: { id: w.id }, data: data as never }), controller);
        const frozenAt = new Date();
        await set({ status: 'FROZEN', frozenAt, frozenByUserId: clerk.userId, freezeCode: 'INCIDENT', version: { increment: 1 } });
        await expect(set({ frozenByUserId: controller.userId, version: { increment: 1 } })).rejects.toThrow(/ERP_WAREHOUSE_FREEZE_FIXED/);
        await expect(set({ status: 'ARCHIVED', frozenAt: null, frozenByUserId: null, freezeCode: null, version: { increment: 1 } })).rejects.toThrow(/ERP_WAREHOUSE_FREEZE_FIXED/);
        const lift = { status: 'ACTIVE', frozenAt: null, frozenByUserId: null, freezeCode: null, version: { increment: 1 } };
        await expect(set(lift)).rejects.toThrow(/ERP_WAREHOUSE_SECOND_PERSON/);
        await expect(set({ ...lift, lastUnfrozenAt: new Date(), lastUnfrozenByUserId: clerk.userId })).rejects.toThrow(/ERP_WAREHOUSE_SECOND_PERSON/);
        const good = { ...lift, lastUnfrozenAt: new Date(), lastUnfrozenByUserId: controller.userId };
        const damage = (onHand: string) =>
            prisma.$transaction([
                prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`),
                prisma.$executeRawUnsafe('UPDATE "ErpStockBalance" SET "onHand" = $2::numeric WHERE "warehouseId" = $1', w.id, onHand),
            ]);
        await damage('2');
        await expect(set(good)).rejects.toThrow(/ERP_WAREHOUSE_NOT_RECONCILED/);
        await damage('3');
        expect(await reasonOf(set(good))).toBe('resolved');
    });

    it('sees and writes nothing of another workspace', async () => {
        const stranger = await world.ctxOf(T2, 'owner2');
        for (const count of [
            (db: PrismaTx) => db.erpStockTransfer.count(), (db: PrismaTx) => db.erpStockTransferLine.count(), (db: PrismaTx) => db.erpStockException.count(),
        ]) {
            expect(await as(count)).toBeGreaterThan(0);
            expect(await as(count, stranger)).toBe(0);
        }
        // Nor of its own, in a context that does not hold ERP.
        const without: RequestContext = { ...clerk, heldModules: [] };
        expect(await as((db) => db.erpStockTransfer.count(), without)).toBe(0);
        const foreign = { tenantId: T1, transferId: sent.transfer.id, lineNo: 1, itemId: item.id, itemSku: '', unitCode: 'PCS', sent: '1' };
        await expect(as((db) => db.erpStockTransferLine.create({ data: foreign }), stranger)).rejects.toThrow(/row-level security|ERP_STOCK_TRANSFER_INVALID/);
    });
});
