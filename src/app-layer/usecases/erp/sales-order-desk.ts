/**
 * What a sales order's screens need beside the order itself (Inflect Business
 * P25.3d2): who its customer is and where it ships from, how each item is
 * counted and tracked, which lots and serial numbers are held for it and
 * which are still out, and what this person may do to it now.
 *
 * Read-only, inside the transaction of the read that calls it
 * (`getErpSalesOrder`, `listErpSalesOrders`), which has asked
 * `erp_inventory.view`. It carries the customer's legal name because goods are
 * sent to somebody, and no other detail of them; and never what goods cost.
 *
 * @module usecases/erp/sales-order-desk
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { ERP_SALES_ORDER_OPEN, ERP_SALES_ORDER_TAKES_BACK, salesConfirmRefusal, salesLineReturnable, salesStepAllowed, type ErpSalesConfirmRule } from '@/lib/erp/sales-orders';
import { ERP_STOCK_WRITES_ACTIVE } from '@/lib/erp/stock-brake';
import type { ErpSalesOrderView, SalesOrderRow } from './sales-orders';
import { holdsErpInventoryKey, holdsErpKey, isErpPerson } from './policy';

/** The most lots, serial numbers or places one order's read names; more says so. */
const PLACES_MAX = 1000;
const ZERO = BigInt(0);

const customerSelect = { id: true, customerNumber: true, legalName: true, status: true } as const;
const warehouseSelect = { id: true, warehouseCode: true, warehouseLabel: true, status: true } as const;

/** The customer's name and the warehouse's code for each order of a page. */
export async function salesOrderListLabelsInTx(db: PrismaTx, ctx: RequestContext, page: readonly SalesOrderRow[]) {
    const customerIds = [...new Set(page.map((o) => o.customerId))];
    const warehouseIds = [...new Set(page.map((o) => o.warehouseId))];
    const customers = new Map((await db.erpCustomer.findMany({
        where: { tenantId: ctx.tenantId, id: { in: customerIds } }, select: customerSelect, take: customerIds.length + 1,
    })).map((c) => [c.id, c.legalName]));
    const warehouses = new Map((await db.erpWarehouse.findMany({
        where: { tenantId: ctx.tenantId, id: { in: warehouseIds } }, select: warehouseSelect, take: warehouseIds.length + 1,
    })).map((w) => [w.id, w.warehouseCode]));
    return (row: Pick<SalesOrderRow, 'customerId' | 'warehouseId'>) => ({
        customerLabel: customers.get(row.customerId) ?? null, warehouseCode: warehouses.get(row.warehouseId) ?? null,
    });
}

/** What is still held for the order, place by place, the soonest expiry first. */
async function heldPlacesInTx(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const open = await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT r."id" FROM "ErpStockReservation" r
          WHERE r."tenantId" = $1 AND r."sourceKind" = 'SALES_ORDER' AND r."sourceId" = $2 AND r."quantity" > r."consumed" + r."released"
          ORDER BY r."createdAt", r."id" LIMIT ${PLACES_MAX + 1}`,
        ctx.tenantId, orderId,
    );
    const rows = await db.erpStockReservation.findMany({
        where: { tenantId: ctx.tenantId, id: { in: open.slice(0, PLACES_MAX).map((r) => r.id) } }, take: PLACES_MAX,
        select: { id: true, sourceLineId: true, lotId: true, movementLineId: true, quantity: true, consumed: true, released: true },
    });
    const codes = new Map((await db.erpStockMovementLine.findMany({
        where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.movementLineId) } }, take: PLACES_MAX,
        select: { id: true, binCode: true, lotCode: true, serialCode: true },
    })).map((l) => [l.id, l]));
    const lots = new Map((await db.erpStockLot.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set(rows.flatMap((r) => r.lotId ?? []))] } }, take: PLACES_MAX,
        select: { id: true, expiryDay: true },
    })).map((l) => [l.id, l.expiryDay ? dateAsDay(l.expiryDay) : null]));
    const items = rows.map((r) => {
        const at = codes.get(r.movementLineId);
        return {
            reservationId: r.id, lineId: r.sourceLineId, binCode: at?.binCode ?? '', lotCode: at?.lotCode ?? null, serialCode: at?.serialCode ?? null,
            expiryDay: r.lotId ? lots.get(r.lotId) ?? null : null,
            openQuantity: formatQuantity(quantityOf(r.quantity) - quantityOf(r.consumed) - quantityOf(r.released)),
        };
    }).sort((a, b) => (a.expiryDay ?? '9999').localeCompare(b.expiryDay ?? '9999') || a.binCode.localeCompare(b.binCode)
        || (a.serialCode ?? '').localeCompare(b.serialCode ?? '') || a.reservationId.localeCompare(b.reservationId));
    return { items, complete: open.length <= PLACES_MAX };
}

/** What went out on each line and has not come back, by lot and serial number. */
async function stillOutInTx(db: PrismaTx, ctx: RequestContext, lineIds: string[]) {
    const rows = await db.erpStockMovementLine.groupBy({
        by: ['sourceLineId', 'lotCode', 'serialCode'],
        where: { tenantId: ctx.tenantId, sourceLineId: { in: lineIds }, onHandDelta: { not: 0 } },
        _sum: { onHandDelta: true },
        having: { onHandDelta: { _sum: { lt: 0 } } },
        orderBy: [{ sourceLineId: 'asc' }, { lotCode: 'asc' }, { serialCode: 'asc' }],
        take: PLACES_MAX + 1,
    });
    return {
        complete: rows.length <= PLACES_MAX,
        items: rows.slice(0, PLACES_MAX).map((r) => ({
            lineId: r.sourceLineId, lotCode: r.lotCode, serialCode: r.serialCode,
            quantity: formatQuantity(r._sum.onHandDelta ? -quantityOf(r._sum.onHandDelta) : ZERO),
        })),
    };
}

export async function salesOrderDeskInTx(db: PrismaTx, ctx: RequestContext, order: ErpSalesOrderView) {
    const customer = await db.erpCustomer.findFirst({ where: { id: order.customerId, tenantId: ctx.tenantId }, select: customerSelect });
    const warehouse = await db.erpWarehouse.findFirst({ where: { id: order.warehouseId, tenantId: ctx.tenantId }, select: warehouseSelect });
    const itemIds = [...new Set(order.lines.map((l) => l.itemId))];
    const items = await db.erpItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: itemIds } }, take: itemIds.length + 1,
        select: {
            id: true, itemLabel: true, unit: { select: { id: true, unitCode: true, quantityDecimals: true } },
            stockRule: { select: { tracking: true, expiryTracked: true } },
        },
    });
    const unitCodes = [...new Set(order.lines.map((l) => l.unitCode))];
    const units = await db.erpUnit.findMany({ where: { tenantId: ctx.tenantId, unitCode: { in: unitCodes } }, select: { id: true, unitCode: true }, take: unitCodes.length + 1 });
    const held = await heldPlacesInTx(db, ctx, order.id);
    const out = await stillOutInTx(db, ctx, order.lines.map((l) => l.id));
    return {
        customer, warehouse,
        items: items.map(({ unit, stockRule, ...i }) => ({
            ...i, baseUnitCode: unit.unitCode, quantityDecimals: unit.quantityDecimals,
            tracking: stockRule?.tracking ?? ('NONE' as const), expiryTracked: stockRule?.expiryTracked ?? false,
        })),
        /** The units the order is written in, by code: what an edit sends back. */
        units,
        held: held.items, out: out.items,
        /** False when the order holds or sent more places than one read names. */
        complete: held.complete && out.complete,
    };
}

/**
 * What this person may do to the order as it stands: the keys and the steps
 * the usecases ask, so a screen offers what the server would take. The server
 * decides again, on fresh figures and under its locks. `confirmRule` is the
 * workspace's rule for a draft now, and `confirmRefusal` why this person may
 * not confirm it, so a screen says who may.
 */
export function salesOrderAffordances(ctx: RequestContext, order: ErpSalesOrderView, confirmRule: ErpSalesConfirmRule) {
    const writes = holdsErpInventoryKey(ctx, 'sales') && isErpPerson(ctx);
    const confirms = writes && salesStepAllowed('CONFIRM', order.status);
    const confirmRefusal = confirms ? salesConfirmRefusal(confirmRule, { userId: ctx.userId, mayApprove: holdsErpInventoryKey(ctx, 'approve') }, order) : null;
    const keeps = holdsErpInventoryKey(ctx, 'warehouse');
    const moves = keeps && ERP_STOCK_WRITES_ACTIVE && ERP_SALES_ORDER_OPEN.includes(order.status);
    const takesBack = keeps && ERP_STOCK_WRITES_ACTIVE && ERP_SALES_ORDER_TAKES_BACK.includes(order.status);
    const some = (figure: (l: ErpSalesOrderView['lines'][number]) => bigint) => order.lines.some((l) => figure(l) > ZERO);
    const holds = some((l) => quantityOf(l.reservedQuantity));
    return {
        // Its form picks from the customers, which are read with the books' view key.
        edit: writes && holdsErpKey(ctx, 'view') && salesStepAllowed('EDIT', order.status),
        confirm: confirms && confirmRefusal === null,
        confirmRule: salesStepAllowed('CONFIRM', order.status) ? confirmRule : null,
        confirmRefusal,
        // Held stock is let go first, by whoever keeps the warehouse.
        cancel: writes && salesStepAllowed('CANCEL', order.status) && !holds,
        releaseBeforeCancel: writes && salesStepAllowed('CANCEL', order.status) && holds,
        close: writes && salesStepAllowed('CLOSE', order.status) && !holds,
        releaseBeforeClose: writes && salesStepAllowed('CLOSE', order.status) && holds,
        reserve: moves && some((l) => quantityOf(l.unreservedQuantity)),
        release: moves && holds,
        dispatch: moves && holds,
        returnFromCustomer: takesBack && some((l) => salesLineReturnable(l).fromCustomer),
        returnUndelivered: takesBack && some((l) => salesLineReturnable(l).undelivered),
        recordOutcome: keeps,
    };
}
