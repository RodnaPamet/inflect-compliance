/**
 * Warehouses, bins and items for the ERP stock suites (Inflect Business P25),
 * on top of `ledgerWorld`. Master records are made with the owning client;
 * every stock figure is made by the usecases, as a person would.
 *
 * People: `owner` and `controller` (both OWNER) prepare and approve; `clerk`
 * (EDITOR) works the warehouse; `reader` and `auditor` only read.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { LedgerWorld } from './erp-ledger-fixture';
import { decideStockActivation, prepareStockActivation, type StockActivationLineRequest } from '@/app-layer/usecases/erp/stock-activations';

export const stockCommand = (): string => `cmd-${randomUUID()}`;

export interface StockWarehouse { id: string; code: string; a1: string; b1: string; quarantine: string }
export interface StockItemRecord { id: string; sku: string }

export interface StockWorld {
    unitId: string;
    boxId: string;
    item(tracking?: 'NONE' | 'LOT' | 'SERIAL', opts?: { expiry?: boolean; tenantId?: string }): Promise<StockItemRecord>;
    /** A warehouse another system keeps, with two storage bins and a quarantine bin. */
    externalWarehouse(tenantId?: string): Promise<StockWarehouse>;
    /** A warehouse ERP keeps, opened with the lines (none: an empty opening). */
    erpWarehouse(lines?: (w: StockWarehouse) => StockActivationLineRequest[], cutoverAt?: Date): Promise<StockWarehouse>;
    /** `onHand/reserved` summed over an item's balances in a warehouse. */
    balance(warehouseId: string, itemId: string): Promise<string>;
}

export async function stockWorld(prisma: PrismaClient, world: LedgerWorld): Promise<StockWorld> {
    let serial = 0;
    const units = new Map<string, string>();
    const unitOf = async (tenantId: string): Promise<string> => {
        const known = units.get(tenantId);
        if (known) return known;
        const row = await prisma.erpUnit.create({ data: { tenantId, unitCode: 'PCS', unitLabel: 'Piece', quantityDecimals: 0 } });
        units.set(tenantId, row.id);
        return row.id;
    };
    const unitId = await unitOf(world.T1);
    const boxId = (await prisma.erpUnit.create({ data: { tenantId: world.T1, unitCode: 'BOX', unitLabel: 'Box', quantityDecimals: 0 } })).id;

    const item: StockWorld['item'] = async (tracking = 'NONE', opts = {}) => {
        const tenantId = opts.tenantId ?? world.T1;
        const sku = `SKU-${++serial}`;
        const row = await prisma.erpItem.create({
            data: { tenantId, sku, itemLabel: `Item ${sku}`, itemLabelKey: sku.toLowerCase(), unitId: await unitOf(tenantId), listPrice: '10', vatRateBp: 2000 },
        });
        if (tracking !== 'NONE') {
            await prisma.erpItemStockRule.create({ data: { tenantId, itemId: row.id, tracking, expiryTracked: opts.expiry ?? false } });
        }
        return { id: row.id, sku };
    };

    const externalWarehouse: StockWorld['externalWarehouse'] = async (tenantId = world.T1) => {
        const code = `W${++serial}`;
        const w = await prisma.erpWarehouse.create({ data: { tenantId, warehouseCode: code, warehouseLabel: `Warehouse ${code}` } });
        const bin = async (binCode: string, binUse: 'STORAGE' | 'QUARANTINE') =>
            (await prisma.erpBin.create({ data: { tenantId, warehouseId: w.id, binCode, binUse } })).id;
        await prisma.erpStockAuthority.create({
            data: { tenantId, warehouseId: w.id, writer: 'EXTERNAL', externalSystem: 'Old system', validFrom: new Date(Date.now() - 90 * 86_400_000) },
        });
        return { id: w.id, code, a1: await bin('A1', 'STORAGE'), b1: await bin('B1', 'STORAGE'), quarantine: await bin('Q1', 'QUARANTINE') };
    };

    const erpWarehouse: StockWorld['erpWarehouse'] = async (linesOf, cutoverAt = new Date(Date.now() - 3_600_000)) => {
        const w = await externalWarehouse();
        const lines = linesOf?.(w) ?? [];
        const { activation } = await prepareStockActivation(await world.ctxOf(world.T1, 'owner'), {
            warehouseId: w.id, cutoverAt: cutoverAt.toISOString(), lines, emptyOpening: lines.length === 0, commandId: stockCommand(),
        });
        await decideStockActivation(await world.ctxOf(world.T1, 'controller'), activation.id, { decision: 'APPROVE', contentHash: activation.contentHash });
        return w;
    };

    const balance: StockWorld['balance'] = async (warehouseId, itemId) => {
        const sum = await prisma.erpStockBalance.aggregate({ where: { warehouseId, itemId }, _sum: { onHand: true, reserved: true } });
        return `${sum._sum.onHand ?? 0}/${sum._sum.reserved ?? 0}`;
    };

    return { unitId, boxId, item, externalWarehouse, erpWarehouse, balance };
}

type DeleteIn = (where: { where: { tenantId: { in: string[] } } }) => Promise<unknown>;

/** The stock tables and the master records above, in the order their keys allow. */
export function stockTables(prisma: PrismaClient): DeleteIn[] {
    return [
        (w) => prisma.taskLink.deleteMany(w),
        (w) => prisma.task.deleteMany(w),
        (w) => prisma.erpDeliveryOutcome.deleteMany(w),
        (w) => prisma.erpSalesOrder.deleteMany(w),
        (w) => prisma.erpOutlet.deleteMany(w),
        (w) => prisma.erpCostEvent.deleteMany(w),
        (w) => prisma.erpStockReservation.deleteMany(w),
        (w) => prisma.erpStockException.deleteMany(w),
        (w) => prisma.erpStockTransferLine.deleteMany(w),
        (w) => prisma.erpStockTransfer.deleteMany(w),
        (w) => prisma.erpStockMovementLine.deleteMany(w),
        (w) => prisma.erpStockMovement.deleteMany(w),
        (w) => prisma.erpStockBalance.deleteMany(w),
        (w) => prisma.erpStockSerial.deleteMany(w),
        (w) => prisma.erpStockLot.deleteMany(w),
        (w) => prisma.erpStockAuthority.deleteMany(w),
        (w) => prisma.erpStockActivation.deleteMany(w),
        (w) => prisma.erpStockCorrection.deleteMany(w),
        (w) => prisma.erpBin.deleteMany(w),
        (w) => prisma.erpWarehouse.deleteMany(w),
        (w) => prisma.erpItemStockRule.deleteMany(w),
        (w) => prisma.erpItemUnitConversion.deleteMany(w),
        (w) => prisma.erpItem.deleteMany(w),
        (w) => prisma.erpUnit.deleteMany(w),
    ];
}
