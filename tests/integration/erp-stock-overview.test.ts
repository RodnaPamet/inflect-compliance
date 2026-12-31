/**
 * The reads the stock and warehouse screens added (Inflect Business P25.2c),
 * against the real database: the stock list says what the item's own answer
 * says, a frozen warehouse says when it was confirmed, a warehouse another
 * system keeps has no figure at all, and one workspace never reads another's.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, stockTables, stockWorld, type StockItemRecord, type StockWarehouse, type StockWorld } from '../helpers/erp-stock-fixture';
import { fieldNamesOf } from '../helpers/field-names';
import { erpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { listErpStockItems } from '@/app-layer/usecases/erp/stock-items';
import { reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { listErpStockOverview, type ErpStockOverviewRow } from '@/app-layer/usecases/erp/stock-overview';
import { getErpStockAvailability, listErpStockReservations } from '@/app-layer/usecases/erp/stock-reads';
import { dispatchErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { freezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { ErpStockItemListQuery } from '@/app-layer/schemas/erp/inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstl');
const { T1, T2 } = world;
let stock: StockWorld;
let owner: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;

let plain: StockItemRecord;
let lots: StockItemRecord;
let live: StockWarehouse;
let target: StockWarehouse;
let external: StockWarehouse;

const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
    await world.setUp();
    stock = await stockWorld(prisma, world);
    owner = await world.ctxOf(T1, 'owner');
    clerk = await world.ctxOf(T1, 'clerk');
    reader = await world.ctxOf(T1, 'reader');
    plain = await stock.item();
    lots = await stock.item('LOT', { expiry: true });
    live = await stock.erpWarehouse((w) => [
        { itemId: plain.id, binId: w.a1, quantity: '10' },
        { itemId: plain.id, binId: w.quarantine, quantity: '3' },
        { itemId: lots.id, binId: w.a1, quantity: '4', lotCode: 'GOOD', expiryDay: day(30) },
        { itemId: lots.id, binId: w.a1, quantity: '2', lotCode: 'LATE', expiryDay: day(-3) },
    ]);
    target = await stock.erpWarehouse();
    external = await stock.externalWarehouse();
    await reserveErpStock(clerk, { warehouseId: live.id, lines: [{ itemId: plain.id, quantity: '4' }], commandId: stockCommand() });
    await dispatchErpStockTransfer(clerk, { fromWarehouseId: live.id, toWarehouseId: target.id, lines: [{ itemId: plain.id, quantity: '1' }], commandId: stockCommand() });
}, 90_000);

afterAll(async () => {
    await world.tearDown(stockTables(prisma));
    await prisma.$disconnect();
}, 60_000);

const rowOf = (rows: readonly ErpStockOverviewRow[], itemId: string, warehouseId: string) =>
    rows.find((r) => r.itemId === itemId && r.warehouseId === warehouseId);

describe('the stock list', () => {
    it('gives each item and warehouse the figures its own availability answer gives', async () => {
        const overview = await listErpStockOverview(reader);
        expect(rowOf(overview.items, plain.id, live.id)).toMatchObject({
            sku: plain.sku, unitCode: 'PCS', label: 'LIVE', confirmedAt: null,
            onHand: '12', reserved: '4', quarantined: '3', expired: '0', available: '5', inTransit: '0',
        });
        expect(rowOf(overview.items, lots.id, live.id)).toMatchObject({ onHand: '6', expired: '2', available: '4' });
        // Nothing lies there yet; one unit is on its way.
        expect(rowOf(overview.items, plain.id, target.id)).toMatchObject({ onHand: '0', available: '0', inTransit: '1' });
        expect(rowOf(overview.items, lots.id, target.id)).toBeUndefined();
        for (const item of [plain, lots]) {
            const answer = await getErpStockAvailability(reader, { itemId: item.id });
            for (const w of answer.warehouses) {
                const row = rowOf(overview.items, item.id, w.warehouseId);
                if (!row) continue;
                const { onHand, reserved, quarantined, expired, available } = row;
                expect({ onHand, reserved, quarantined, expired, available }).toEqual(w.figures);
                expect(row.inTransit).toBe(w.inTransit);
            }
        }
        expect(fieldNamesOf(overview)).toContain('onHand');
        expect(fieldNamesOf(overview).filter((name) => /price|cost/i.test(name))).toEqual([]);
    });

    it('names a warehouse another system keeps once, and gives it no figure', async () => {
        const overview = await listErpStockOverview(reader);
        expect(overview.external).toEqual([{ warehouseId: external.id, warehouseCode: external.code, warehouseLabel: `Warehouse ${external.code}`, externalSystem: 'Old system' }]);
        expect(overview.items.some((r) => r.warehouseId === external.id)).toBe(false);
        expect(await listErpStockOverview(reader, { warehouseId: external.id })).toMatchObject({ items: [], nextCursor: null });
    });

    it('reads one warehouse, finds by name or code, and pages by item without a gap', async () => {
        const only = await listErpStockOverview(reader, { warehouseId: target.id });
        expect(only.items.map((r) => [r.itemId, r.warehouseId])).toEqual([[plain.id, target.id]]);
        expect(only.external).toEqual([]);
        expect(new Set((await listErpStockOverview(reader, { q: lots.sku.toLowerCase() })).items.map((r) => r.itemId))).toEqual(new Set([lots.id]));
        // The pattern characters of a search are plain text.
        expect((await listErpStockOverview(reader, { q: '%' })).items).toEqual([]);
        const first = await listErpStockOverview(reader, { pageSize: 1 });
        expect(new Set(first.items.map((r) => r.itemId))).toEqual(new Set([plain.id]));
        const second = await listErpStockOverview(reader, { pageSize: 1, cursor: first.nextCursor ?? '' });
        expect(new Set(second.items.map((r) => r.itemId))).toEqual(new Set([lots.id]));
        expect(second.nextCursor).toBeNull();
    });

    it('labels a frozen warehouse with the time its figures were confirmed', async () => {
        const item = await stock.item();
        const w = await stock.erpWarehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '7' }]);
        const { version } = await prisma.erpWarehouse.findUniqueOrThrow({ where: { id: w.id } });
        await freezeErpWarehouse(owner, w.id, { expectedVersion: version, freezeCode: 'STOCK_COUNT' });
        const { frozenAt } = await prisma.erpWarehouse.findUniqueOrThrow({ where: { id: w.id } });
        expect((await listErpStockOverview(reader, { warehouseId: w.id })).items).toEqual([
            expect.objectContaining({ itemId: item.id, label: 'FROZEN', confirmedAt: frozenAt?.toISOString(), onHand: '7' }),
        ]);
    });

    it('needs the stock key and stays in its workspace', async () => {
        const noKey = { ...reader, appPermissions: { ...reader.appPermissions, erp_inventory: { ...reader.appPermissions.erp_inventory, view: false } } };
        expect(await reasonOf(listErpStockOverview(noKey))).toBe('ERP_INVENTORY_VIEW_REQUIRED');
        expect(await listErpStockOverview(await world.ctxOf(T2, 'owner2'))).toMatchObject({ items: [], external: [], nextCursor: null });
    });
});

describe('the filters the screens read by', () => {
    it('reads the named items only, never another workspace’s', async () => {
        const foreign = await stock.item('NONE', { tenantId: T2 });
        const { items } = await listErpStockItems(reader, { ids: [lots.id, foreign.id, 'no such id'] });
        expect(items.map((i) => i.id)).toEqual([lots.id]);
        expect(ErpStockItemListQuery.parse({ ids: `${plain.id},${lots.id}` }).ids).toEqual([plain.id, lots.id]);
        expect(ErpStockItemListQuery.safeParse({ ids: Array.from({ length: 101 }, () => plain.id).join(',') }).success).toBe(false);
    });

    it('reads what one order holds', async () => {
        const all = await listErpStockReservations(reader, { warehouseId: live.id });
        expect(all.items).toHaveLength(1);
        const { sourceId } = await prisma.erpStockReservation.findFirstOrThrow({ where: { tenantId: T1, warehouseId: live.id } });
        expect((await listErpStockReservations(reader, { sourceId: randomUUID() })).items).toEqual([]);
        expect((await listErpStockReservations(reader, { sourceId })).items).toEqual(all.items);
    });
});

describe('what the screens offer', () => {
    it('follows each person’s own keys, and offers a key no act that takes a person', async () => {
        expect(erpStockAccess(owner)).toMatchObject({ view: true, warehouse: true, manage: true, approve: true, userId: owner.userId });
        expect(erpStockAccess(clerk)).toMatchObject({ view: true, warehouse: true, manage: false, approve: false });
        expect(erpStockAccess(reader)).toMatchObject({ view: true, warehouse: false, manage: false, approve: false });
        expect(erpStockAccess({ ...owner, apiKeyId: 'key-1' })).toMatchObject({ view: true, manage: false, approve: false });
    });
});
