/**
 * Freezing a warehouse, letting it go again, and what somebody putting it
 * right reads (Inflect Business P25.2b), against the real database.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { dispatchErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { decideStockCorrection, prepareStockCorrection } from '@/app-layer/usecases/erp/stock-corrections';
import { getErpStockAvailability, listErpStockBalances } from '@/app-layer/usecases/erp/stock-reads';
import { getErpStockConservation, getErpWarehouseRecovery } from '@/app-layer/usecases/erp/stock-recovery';
import { freezeErpWarehouse, unfreezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { getErpWarehouse, updateErpWarehouse } from '@/app-layer/usecases/erp/warehouses';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpswf');
const { T1, T2 } = world;
let stock: StockWorld;
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;

const versionOf = async (w: StockWarehouse): Promise<number> => (await getErpWarehouse(clerk, w.id)).warehouse.version;
const freeze = async (w: StockWarehouse, ctx = owner) => freezeErpWarehouse(ctx, w.id, { expectedVersion: await versionOf(w), freezeCode: 'STOCK_COUNT' });
const unfreeze = async (w: StockWarehouse, ctx = controller) => unfreezeErpWarehouse(ctx, w.id, { expectedVersion: await versionOf(w) });
const sellOne = (w: StockWarehouse, itemId: string) =>
    reasonOf(dispatchErpStock(clerk, { warehouseId: w.id, lines: [{ itemId, quantity: '1' }], commandId: stockCommand() }));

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

describe('a freeze', () => {
    it('stops the warehouse, marks its figures, and is lifted by a second person', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        const frozen = await freeze(w);
        expect(frozen).toMatchObject({ status: 'FROZEN', freezeCode: 'STOCK_COUNT', frozenByUserId: owner.userId });
        expect(await sellOne(w, item.id)).toBe('ERP_WAREHOUSE_FROZEN');
        const confirmedAt = frozen.frozenAt?.toISOString();
        const read = await getErpStockAvailability(clerk, { itemId: item.id, warehouseId: w.id });
        expect(read.warehouses[0]).toMatchObject({ label: 'FROZEN', confirmedAt, figures: { onHand: '10' } });
        // On hand, and promised to nobody.
        expect(read.totals).toMatchObject({ onHand: '10', available: '0' });
        expect((await listErpStockBalances(clerk, { warehouseId: w.id })).items[0]).toMatchObject({ label: 'FROZEN', confirmedAt });
        expect(await getErpWarehouseRecovery(clerk, w.id)).toMatchObject({ label: 'FROZEN', confirmedAt, freezeCode: 'STOCK_COUNT', reconciliation: { state: 'RECONCILED' } });

        expect(await reasonOf(freeze(w, controller))).toBe('ERP_WAREHOUSE_FROZEN');
        expect(await reasonOf(unfreeze(w, owner))).toBe('ERP_STOCK_SECOND_PERSON');
        const free = await unfreeze(w);
        expect(free).toMatchObject({
            warehouse: { status: 'ACTIVE', frozenAt: null, freezeCode: null, lastUnfrozenByUserId: controller.userId }, reconciliation: { state: 'RECONCILED' },
        });
        expect(await sellOne(w, item.id)).toBe('resolved');
        expect(await reasonOf(unfreeze(w))).toBe('ERP_WAREHOUSE_NOT_FROZEN');
        const trail = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: w.id, action: { in: ['ERP_WAREHOUSE_FROZEN', 'ERP_WAREHOUSE_UNFROZEN', 'AUTHZ_DENIED'] } } });
        expect(trail.map((r) => r.action).sort()).toEqual(['AUTHZ_DENIED', 'ERP_WAREHOUSE_FROZEN', 'ERP_WAREHOUSE_UNFROZEN']);
    });

    it('two people at once freeze it once, and a page that is out of date changes nothing', async () => {
        const w = await stock.erpWarehouse();
        const expectedVersion = await versionOf(w);
        const answers = await Promise.all([owner, controller].map((ctx) => reasonOf(freezeErpWarehouse(ctx, w.id, { expectedVersion, freezeCode: 'INCIDENT' }))));
        expect(answers.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
        expect(await reasonOf(unfreezeErpWarehouse(controller, w.id, { expectedVersion }))).toBe('ERP_STALE_VERSION');
    });

    it('takes the keys for it, a person, and a warehouse ERP keeps', async () => {
        const w = await stock.erpWarehouse();
        for (const person of ['clerk', 'reader', 'auditor'] as const) {
            await expect(freeze(w, await world.ctxOf(T1, person))).rejects.toMatchObject({ status: 403 });
            await expect(unfreeze(w, await world.ctxOf(T1, person))).rejects.toMatchObject({ status: 403 });
        }
        await freeze(w);
        await expect(unfreeze(w, { ...controller, apiKeyId: 'key-1' })).rejects.toMatchObject({ status: 403 });
        const external = await stock.externalWarehouse();
        expect(await reasonOf(freeze(external))).toBe('ERP_STOCK_WRITER_EXTERNAL');
        await expect(freezeErpWarehouse(await world.ctxOf(T2, 'owner2'), w.id, { expectedVersion: 1, freezeCode: 'RECALL' })).rejects.toMatchObject({ status: 404 });
        // An archive is not a way round it.
        expect(await reasonOf(updateErpWarehouse(owner, w.id, { expectedVersion: await versionOf(w), status: 'ARCHIVED' }))).not.toBe('resolved');
    });
});

describe('putting a warehouse right', () => {
    it('stays frozen until every balance is the sum of its journal again', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
        await freeze(w);
        // What nothing in the product can do: a balance changed behind the journal's back.
        const damage = (onHand: string) =>
            prisma.$transaction([
                prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`),
                prisma.$executeRawUnsafe('UPDATE "ErpStockBalance" SET "onHand" = $2::numeric WHERE "warehouseId" = $1', w.id, onHand),
            ]);
        await damage('8');
        const recovery = await getErpWarehouseRecovery(clerk, w.id);
        expect(recovery.reconciliation).toMatchObject({
            state: 'DIFFERENT', different: 1, differences: [{ itemId: item.id, binId: w.a1, journalOnHand: '10', balanceOnHand: '8' }],
        });
        expect((await getErpStockConservation(clerk, { itemId: item.id })).items[0]).toMatchObject({ state: 'DIFFERENT', accounted: '8', journal: '10' });
        expect(await reasonOf(unfreeze(w))).toBe('ERP_WAREHOUSE_NOT_RECONCILED');
        await damage('10');
        const { correction } = await prepareStockCorrection(owner, {
            warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', commandId: stockCommand(), lines: [{ itemId: item.id, binId: w.a1, direction: 'OUT', quantity: '3' }],
        });
        await decideStockCorrection(controller, correction.id, { decision: 'APPROVE', contentHash: correction.contentHash });
        expect((await unfreeze(w)).reconciliation).toMatchObject({ state: 'RECONCILED', different: 0 });
        expect(await stock.balance(w.id, item.id)).toBe('7/0');
    });

    it('a warehouse nothing has moved in is empty, never reconciled, and may still be let go', async () => {
        const w = await stock.erpWarehouse();
        await freeze(w);
        expect(await getErpWarehouseRecovery(clerk, w.id)).toMatchObject({ reconciliation: { state: 'EMPTY', places: 0 }, lastMovement: null });
        expect((await unfreeze(w)).reconciliation.state).toBe('EMPTY');
        const item = await stock.item();
        expect((await getErpStockConservation(clerk, { itemId: item.id })).items).toMatchObject([{ state: 'EMPTY', accounted: '0' }]);
    });
});
