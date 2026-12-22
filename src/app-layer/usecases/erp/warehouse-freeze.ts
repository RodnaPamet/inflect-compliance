/**
 * Stopping a warehouse, and letting it go again (Inflect Business P25.2b).
 *
 * A frozen warehouse takes no movement but an approved correction; its
 * figures read as confirmed when it was frozen. One person freezes it, with a
 * closed reason. Another, who may approve, lifts it, and only while every
 * balance is the sum of its journal and every reservation is accounted for:
 * the freeze ends in a reconciled warehouse or it does not end. The database
 * holds the same two rules (`erp_warehouse_freeze_guard`).
 *
 * @module usecases/erp/warehouse-freeze
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import type { WarehouseFreezeCode } from '@/lib/erp/stock-transfers';
import { readOpenStockWindowInTx } from './stock-activations';
import { lockStockInTx, runStockTx } from './stock-journal';
import { reconcileWarehouseInTx } from './stock-reads';
import { lockErpStockMaster, readWarehouse, type ErpWarehouseView } from './warehouses';
import { assertErpInventory, assertErpInventoryPerson, erpStaleVersion, isErpRecordId, recordErpDenial } from './policy';

/** The warehouse as it stands, held against every movement and every other change of it. */
async function heldWarehouse(db: PrismaTx, ctx: RequestContext, warehouseId: string, expectedVersion: number): Promise<ErpWarehouseView> {
    await lockErpStockMaster(db, ctx.tenantId);
    await lockStockInTx(db, ctx, { warehouseIds: [warehouseId], itemIds: [], exclusive: true });
    const current = await readWarehouse(db, ctx, warehouseId);
    if (current.version !== expectedVersion) throw erpStaleVersion('warehouse', current);
    return current;
}

/** Stop every movement of a warehouse whose stock ERP keeps, corrections apart. */
export async function freezeErpWarehouse(
    ctx: RequestContext, warehouseId: string, input: { expectedVersion: number; freezeCode: WarehouseFreezeCode },
): Promise<ErpWarehouseView> {
    await assertErpInventory(ctx, 'manage', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    return runStockTx(ctx, async (db) => {
        const current = await heldWarehouse(db, ctx, warehouseId, input.expectedVersion);
        if (current.status === 'FROZEN') throw new ConflictError('This warehouse is already frozen.', { reason: 'ERP_WAREHOUSE_FROZEN' });
        if (current.status === 'ARCHIVED') throw new ConflictError('The warehouse is archived.', { reason: 'ERP_WAREHOUSE_ARCHIVED' });
        if ((await readOpenStockWindowInTx(db, ctx, warehouseId))?.writer !== 'ERP') {
            throw new ConflictError('Another system keeps the stock of this warehouse.', { reason: 'ERP_STOCK_WRITER_EXTERNAL' });
        }
        const frozenAt = new Date();
        await db.erpWarehouse.updateMany({
            where: { tenantId: ctx.tenantId, id: warehouseId, version: current.version },
            data: { status: 'FROZEN', frozenAt, frozenByUserId: ctx.userId, freezeCode: input.freezeCode, version: { increment: 1 } },
        });
        await logEvent(db, ctx, {
            action: 'ERP_WAREHOUSE_FROZEN', entityType: 'ErpWarehouse', entityId: warehouseId,
            detailsJson: {
                category: 'custom', event: 'erp_warehouse_frozen', freezeCode: input.freezeCode, frozenAt: frozenAt.toISOString(), version: current.version + 1,
            },
        });
        return readWarehouse(db, ctx, warehouseId);
    });
}

/** Let a frozen warehouse go: a second person, and a warehouse that reconciles. */
export async function unfreezeErpWarehouse(ctx: RequestContext, warehouseId: string, input: { expectedVersion: number }) {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    return runStockTx(ctx, async (db) => {
        const current = await heldWarehouse(db, ctx, warehouseId, input.expectedVersion);
        if (current.status !== 'FROZEN' || !current.frozenAt) throw new ConflictError('This warehouse is not frozen.', { reason: 'ERP_WAREHOUSE_NOT_FROZEN' });
        if (current.frozenByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpWarehouse', warehouseId, 'ERP_STOCK_SECOND_PERSON');
            throw forbidden('A freeze is lifted by somebody other than the person who made it.', { reason: 'ERP_STOCK_SECOND_PERSON' });
        }
        const reconciliation = await reconcileWarehouseInTx(db, ctx, warehouseId);
        if (reconciliation.state === 'DIFFERENT') {
            throw new ConflictError('The balances of this warehouse are not the sum of its journal. Correct them first.', {
                reason: 'ERP_WAREHOUSE_NOT_RECONCILED', different: reconciliation.different,
            });
        }
        // Never before the freeze, whatever two clocks say.
        const lastUnfrozenAt = new Date(Math.max(Date.now(), current.frozenAt.getTime()));
        await db.erpWarehouse.updateMany({
            where: { tenantId: ctx.tenantId, id: warehouseId, version: current.version },
            data: {
                status: 'ACTIVE', frozenAt: null, frozenByUserId: null, freezeCode: null, lastUnfrozenAt, lastUnfrozenByUserId: ctx.userId,
                version: { increment: 1 },
            },
        });
        await logEvent(db, ctx, {
            action: 'ERP_WAREHOUSE_UNFROZEN', entityType: 'ErpWarehouse', entityId: warehouseId,
            detailsJson: {
                category: 'custom', event: 'erp_warehouse_unfrozen', freezeCode: current.freezeCode, frozenAt: current.frozenAt.toISOString(),
                frozenByUserId: current.frozenByUserId, reconciliation: reconciliation.state, places: reconciliation.places, version: current.version + 1,
            },
        });
        return { warehouse: await readWarehouse(db, ctx, warehouseId), reconciliation };
    });
}
