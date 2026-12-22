/**
 * ERP's own sales orders (Inflect Business P25.3a): what a customer ordered
 * from one warehouse, with no CRM behind it. Drafted, confirmed, cancelled
 * and read here; its stock is `sales-order-stock.ts`, and what became of each
 * delivery is `delivery-outcomes.ts`.
 *
 * Rules a careless edit undoes:
 * - An order moves no stock and writes no document of account. It reaches an
 *   invoice the way any native order does: finance routes it (`bindErpSource`,
 *   `NATIVE_ORDER`) naming the order's label, and the read here shows those
 *   requests. An invoice in turn moves no stock.
 * - What it says is written once (trigger). A wrong draft is cancelled and
 *   written again, so there is one content to confirm, ship and invoice.
 * - How much of a line went out is the triggers', never a write here.
 * - Drafting, confirming and cancelling take `erp_accounting.accounting_manage`
 *   as a person, the key ERP's sales documents take: an order is a price
 *   agreed with a customer. Reads take `erp_inventory.view` and carry the
 *   selling price, never what the goods cost.
 *
 * @module usecases/erp/sales-orders
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_MAX_MINOR } from '@/lib/erp/ledger';
import { erpCurrency } from '@/lib/erp/normalize';
import { planPurchaseLine, purchaseTotals, type PlannedPurchaseLine, type PurchaseLineRefusal, type PurchaseUnit } from '@/lib/erp/purchasing';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import {
    ERP_SALES_CANCEL_CODES,
    ERP_SALES_LINES_MAX,
    salesLineFigures,
    salesOrderLabel,
    salesStepAllowed,
    type ErpSalesOrderStatusCode,
} from '@/lib/erp/sales-orders';
import { runStockTx } from './stock-journal';
import { cleanStockReference } from './stock-movements';
import { readOutletInTx } from './outlets';
import {
    assertErpCommandId,
    assertErpInventory,
    assertErpPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
} from './policy';

/** The most movements of one order its read shows; more says so. */
const ORDER_MOVEMENTS_MAX = 500;

// ─── Shapes ───────────────────────────────────────────────────────────────

export interface ErpSalesOrderLineInput {
    itemId: string;
    /** Decimal text in `unitId`, or in the item's own unit. */
    quantity: string;
    unitId?: string | null;
    /** Decimal text per ordered unit; the item's list price when absent. */
    unitPrice?: string | null;
    vatRateBp?: number | null;
}

export interface ErpSalesOrderInput {
    customerId: string;
    warehouseId: string;
    /** The buyer's own order number, or a CRM order's. */
    customerOrderRef?: string | null;
    outletId?: string | null;
    orderedDay: string;
    /** The customer's currency when absent. */
    currency?: string | null;
    lines: ErpSalesOrderLineInput[];
}

const orderSelect = {
    id: true, orderNumber: true, customerId: true, warehouseId: true, customerOrderRef: true, outletId: true, outletRef: true,
    outletShopId: true, orderedDay: true, currency: true, status: true, lineCount: true, netMinor: true, confirmedByUserId: true,
    confirmedAt: true, cancelCode: true, cancelledByUserId: true, cancelledAt: true, createdByUserId: true, version: true, createdAt: true,
} satisfies Prisma.ErpSalesOrderSelect;
export type SalesOrderRow = Prisma.ErpSalesOrderGetPayload<{ select: typeof orderSelect }>;

const lineSelect = {
    id: true, lineNo: true, itemId: true, itemSku: true, unitCode: true, quantityText: true, baseQuantity: true, unitPrice: true,
    netMinor: true, vatRateBp: true, dispatchedQuantity: true, deliveredQuantity: true, returnedQuantity: true, undeliveredQuantity: true,
} satisfies Prisma.ErpSalesOrderLineSelect;

/** An order as a list shows it. */
export function salesOrderSummary(row: SalesOrderRow) {
    return { ...row, orderLabel: salesOrderLabel(row.orderNumber), orderedDay: dateAsDay(row.orderedDay) };
}

function plainLine(l: Prisma.ErpSalesOrderLineGetPayload<{ select: typeof lineSelect }>) {
    return {
        ...l,
        baseQuantity: formatQuantity(quantityOf(l.baseQuantity)),
        dispatchedQuantity: formatQuantity(quantityOf(l.dispatchedQuantity)),
        deliveredQuantity: formatQuantity(quantityOf(l.deliveredQuantity)),
        returnedQuantity: formatQuantity(quantityOf(l.returnedQuantity)),
        undeliveredQuantity: formatQuantity(quantityOf(l.undeliveredQuantity)),
    };
}
export type SalesOrderLine = ReturnType<typeof plainLine>;

// ─── Reading ──────────────────────────────────────────────────────────────

/** An order and its lines, or a 404. */
export async function readSalesOrderInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<{ order: SalesOrderRow; lines: SalesOrderLine[] }> {
    const order = isErpRecordId(orderId)
        ? await db.erpSalesOrder.findFirst({ where: { id: orderId, tenantId: ctx.tenantId }, select: orderSelect })
        : null;
    if (!order) throw notFound('Sales order not found.');
    const lines = await db.erpSalesOrderLine.findMany({
        where: { tenantId: ctx.tenantId, orderId: order.id }, orderBy: { lineNo: 'asc' }, take: ERP_SALES_LINES_MAX, select: lineSelect,
    });
    return { order, lines: lines.map(plainLine) };
}

/** What is still reserved for each line of an order, in millionths. */
export async function openReservedByLineInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<Map<string, bigint>> {
    const rows = await db.erpStockReservation.groupBy({
        by: ['sourceLineId'],
        where: { tenantId: ctx.tenantId, sourceKind: 'SALES_ORDER', sourceId: orderId },
        _sum: { quantity: true, consumed: true, released: true },
    });
    const zero = BigInt(0);
    const sum = (v: Prisma.Decimal | null): bigint => (v ? quantityOf(v) : zero);
    return new Map(rows.flatMap((r) => (r.sourceLineId ? [[r.sourceLineId, sum(r._sum.quantity) - sum(r._sum.consumed) - sum(r._sum.released)] as const] : [])));
}

/** An order, its lines and what each still has to send, held or not. */
export async function salesOrderViewInTx(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const { order, lines } = await readSalesOrderInTx(db, ctx, orderId);
    const reserved = await openReservedByLineInTx(db, ctx, orderId);
    const { vatMinor, grossMinor, byRate } = purchaseTotals(lines);
    return {
        ...salesOrderSummary(order), vatMinor, grossMinor, byRate,
        lines: lines.map((l) => ({ ...l, ...salesLineFigures(l, reserved.get(l.id) ?? BigInt(0)) })),
    };
}
export type ErpSalesOrderView = Awaited<ReturnType<typeof salesOrderViewInTx>>;

/** Every movement of the order, newest first, with what became of each dispatch and whether it was reversed. */
async function orderMovementsInTx(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const rows = await db.erpStockMovement.findMany({
        where: { tenantId: ctx.tenantId, sourceKind: 'SALES_ORDER', sourceId: orderId },
        orderBy: { movementNumber: 'desc' }, take: ORDER_MOVEMENTS_MAX + 1,
        select: {
            id: true, movementNumber: true, kind: true, occurredAt: true, documentRef: true, lineCount: true,
            reversedBy: { select: { id: true }, take: 1 },
        },
    });
    const outcomes = new Map((await db.erpDeliveryOutcome.findMany({
        where: { tenantId: ctx.tenantId, orderId }, take: ORDER_MOVEMENTS_MAX + 1, orderBy: { recordedAt: 'desc' },
        select: { id: true, movementId: true, outcome: true, outcomeDay: true, recordedByUserId: true, recordedAt: true },
    })).map((o) => [o.movementId, o]));
    return {
        complete: rows.length <= ORDER_MOVEMENTS_MAX,
        items: rows.slice(0, ORDER_MOVEMENTS_MAX).map(({ reversedBy, occurredAt, ...m }) => {
            const outcome = outcomes.get(m.id);
            return {
                ...m, occurredAt: occurredAt.toISOString(), reversedByMovementId: reversedBy[0]?.id ?? null,
                outcome: outcome ? { ...outcome, outcomeDay: dateAsDay(outcome.outcomeDay) } : null,
            };
        }),
    };
}

/**
 * One order with its movements and, for somebody who reads the books, the
 * invoice requests that name it. `invoiceRequests` null is "not yours to
 * read", never "none".
 */
export async function getErpSalesOrder(ctx: RequestContext, orderId: string) {
    await assertErpInventory(ctx, 'view', 'ErpSalesOrder', orderId);
    return runInTenantContext(ctx, async (db) => {
        const order = await salesOrderViewInTx(db, ctx, orderId);
        const invoiceRequests = ctx.appPermissions.erp_accounting.view
            ? await db.erpRoutedSource.findMany({
                where: { tenantId: ctx.tenantId, sourceKind: 'NATIVE_ORDER', sourceRef: order.orderLabel },
                orderBy: { sourceRevision: 'desc' }, take: 50,
                select: { id: true, issuer: true, sourceRevision: true, status: true, currency: true, grossMinor: true },
            })
            : null;
        return { order, movements: await orderMovementsInTx(db, ctx, orderId), invoiceRequests };
    });
}

export interface ErpSalesOrderListQuery {
    status?: ErpSalesOrderStatusCode;
    customerId?: string;
    warehouseId?: string;
    outletId?: string;
    customerOrderRef?: string;
    limit?: number;
    cursor?: string;
}

/** The workspace's orders, newest first, without their lines. */
export async function listErpSalesOrders(ctx: RequestContext, query: ErpSalesOrderListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpSalesOrder');
    const take = erpPageSize(query.limit);
    const rows = await runInTenantContext(ctx, (db) => db.erpSalesOrder.findMany({
        where: {
            tenantId: ctx.tenantId, status: query.status, customerId: query.customerId, warehouseId: query.warehouseId,
            outletId: query.outletId, customerOrderRef: query.customerOrderRef,
        },
        orderBy: { orderNumber: 'desc' },
        take: take + 1,
        ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        select: orderSelect,
    }));
    const page = rows.slice(0, take);
    return { items: page.map(salesOrderSummary), nextCursor: rows.length > take ? page[page.length - 1].id : null };
}

// ─── Writing an order ─────────────────────────────────────────────────────

const fieldInvalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });

/** One sentence per refusal of a line, each naming the line. */
function refuseLine(refusal: PurchaseLineRefusal, lineNo: number): never {
    const details = { reason: `ERP_SALES_LINE_${refusal}`, lineNo };
    switch (refusal) {
        case 'QUANTITY_INVALID': throw badRequest('An ordered quantity is a positive number with at most six decimals.', details);
        case 'UNIT_NOT_ORDERABLE': throw badRequest('The item is ordered in its own unit or one with a conversion in use.', details);
        case 'QUANTITY_TOO_FINE': throw badRequest('The quantity is finer than the unit or the item’s own unit allows.', details);
        case 'PRICE_INVALID': throw badRequest('A unit price is a number that is not negative, with at most six decimals.', details);
        case 'VAT_RATE_INVALID': throw badRequest('A VAT rate is 0 to 10000 basis points.', details);
        case 'AMOUNT_TOO_LARGE': throw badRequest('The line comes to more than an order can hold.', details);
        // A list price is per the item's own unit, in its own currency.
        case 'PRICE_REQUIRED':
        case 'BELOW_MINIMUM': throw badRequest('The item has no list price in this unit and currency. Enter a price.', { ...details, reason: 'ERP_SALES_LINE_PRICE_REQUIRED' });
    }
}

type CleanOrder = Required<Omit<ErpSalesOrderInput, 'lines'>> & { lines: Required<ErpSalesOrderLineInput>[] };

function cleanOrder(input: ErpSalesOrderInput): CleanOrder {
    if (!isErpRecordId(input.customerId)) throw badRequest('Choose a customer in use.', fieldInvalid('customerId'));
    if (!isErpRecordId(input.warehouseId)) throw badRequest('Choose a warehouse that is not archived.', fieldInvalid('warehouseId'));
    if (!isCalendarDay(input.orderedDay)) throw badRequest('The ordered day is YYYY-MM-DD.', fieldInvalid('orderedDay'));
    const currency = input.currency == null ? null : erpCurrency(input.currency);
    if (input.currency != null && !currency) throw badRequest('A currency is three capital letters.', fieldInvalid('currency'));
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > ERP_SALES_LINES_MAX) {
        throw badRequest('A sales order has 1 to 100 lines.', fieldInvalid('lines'));
    }
    return {
        customerId: input.customerId, warehouseId: input.warehouseId, outletId: input.outletId ?? null, orderedDay: input.orderedDay, currency,
        customerOrderRef: cleanStockReference('customerOrderRef', input.customerOrderRef),
        lines: input.lines.map((l) => ({
            itemId: l.itemId, quantity: l.quantity, unitId: l.unitId ?? null, unitPrice: l.unitPrice ?? null, vatRateBp: l.vatRateBp ?? null,
        })),
    };
}

const unitSelect = { id: true, unitCode: true, quantityDecimals: true, active: true } as const;

/** Price an order's lines against the items as they read now. */
async function priceLines(db: PrismaTx, ctx: RequestContext, order: CleanOrder, currency: string) {
    const itemIds = [...new Set(order.lines.map((l) => l.itemId))];
    const items = new Map((await db.erpItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: itemIds }, status: 'ACTIVE', itemKind: 'GOODS' },
        select: { id: true, sku: true, vatRateBp: true, listPrice: true, currency: true, unit: { select: unitSelect } }, take: itemIds.length,
    })).map((i) => [i.id, i]));
    const conversions = new Map<string, Array<{ unit: PurchaseUnit; numerator: number; denominator: number }>>();
    for (const row of await db.erpItemUnitConversion.findMany({
        where: { tenantId: ctx.tenantId, itemId: { in: itemIds }, active: true },
        select: { itemId: true, numerator: true, denominator: true, unit: { select: unitSelect } }, take: 5000,
    })) {
        conversions.set(row.itemId, [...(conversions.get(row.itemId) ?? []), row]);
    }
    return order.lines.map((ask, index) => {
        const lineNo = index + 1;
        const item = items.get(ask.itemId);
        if (!item) throw badRequest('Every line names goods in use.', { reason: 'ERP_SALES_LINE_ITEM_INVALID', lineNo });
        const planned = planPurchaseLine(ask, {
            currency, itemVatRateBp: item.vatRateBp, baseUnit: item.unit, conversions: conversions.get(item.id) ?? [],
            // The list price plays the part a supplier's term plays: a price for one unit in one currency.
            term: { supplierSku: null, purchaseUnitId: item.unit.id, minQuantity: '0', unitPrice: item.listPrice, currency: item.currency },
        });
        if ('refusal' in planned) refuseLine(planned.refusal, lineNo);
        const { supplierSku: _supplierSku, ...line }: PlannedPurchaseLine = planned.line;
        return { ...line, lineNo, itemId: item.id, itemSku: item.sku };
    });
}

/** Draft an order. The same command answers with the order it wrote. */
export async function createErpSalesOrder(ctx: RequestContext, input: ErpSalesOrderInput & { commandId: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesOrder');
    const commandId = assertErpCommandId(input.commandId);
    const content = cleanOrder(input);
    const commandHash = erpFingerprint(content);
    return runInTenantContext(ctx, async (db) => {
        // One order at a time takes a number, and a repeated command waits for its first.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-sales-order-number:${ctx.tenantId}`);
        const prior = await db.erpSalesOrder.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another sales order.', { reason: 'ERP_SALES_ORDER_COMMAND_REUSED' });
            }
            return { order: await salesOrderViewInTx(db, ctx, prior.id), replayed: true };
        }
        const customer = await db.erpCustomer.findFirst({ where: { id: content.customerId, tenantId: ctx.tenantId, status: 'ACTIVE' }, select: { currency: true } });
        if (!customer) throw badRequest('Choose a customer in use.', fieldInvalid('customerId'));
        const warehouse = await db.erpWarehouse.findFirst({ where: { id: content.warehouseId, tenantId: ctx.tenantId, status: { not: 'ARCHIVED' } }, select: { id: true } });
        if (!warehouse) throw badRequest('Choose a warehouse that is not archived.', fieldInvalid('warehouseId'));
        const outlet = content.outletId === null ? null : await readOutletInTx(db, ctx, content.outletId);
        if (outlet && outlet.status !== 'ACTIVE') throw badRequest('Choose an outlet in use.', fieldInvalid('outletId'));
        const currency = content.currency ?? customer.currency;
        const lines = await priceLines(db, ctx, content, currency);
        const { netMinor, grossMinor } = purchaseTotals(lines);
        if (grossMinor > ERP_MAX_MINOR) throw badRequest('The order comes to more than an order can hold.', { reason: 'ERP_SALES_ORDER_TOO_LARGE' });

        const last = await db.erpSalesOrder.aggregate({ where: { tenantId: ctx.tenantId }, _max: { orderNumber: true } });
        const orderNumber = (last._max.orderNumber ?? 0) + 1;
        const row = await db.erpSalesOrder.create({
            data: {
                tenantId: ctx.tenantId, orderNumber, customerId: content.customerId, warehouseId: content.warehouseId,
                customerOrderRef: content.customerOrderRef, outletId: outlet?.id ?? null, outletRef: outlet?.outletRef ?? null,
                outletShopId: outlet?.shopId ?? null, orderedDay: dayAsDate(content.orderedDay), currency, lineCount: lines.length, netMinor,
                createdByUserId: ctx.userId, commandId, commandHash,
            },
            select: { id: true },
        });
        await db.erpSalesOrderLine.createMany({ data: lines.map((l) => ({ tenantId: ctx.tenantId, orderId: row.id, ...l })) });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_DRAFTED', entityType: 'ErpSalesOrder', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_sales_order_drafted', orderNumber, customerId: content.customerId, warehouseId: content.warehouseId,
                outletId: outlet?.id ?? null, currency, netMinor, lineCount: lines.length,
            },
        });
        return { order: await salesOrderViewInTx(db, ctx, row.id), replayed: false };
    });
}

/** Move an order one step from the version it was read at, or refuse it as stale. */
async function takeStep(
    db: PrismaTx, ctx: RequestContext, orderId: string, expectedVersion: number, step: Parameters<typeof salesStepAllowed>[0],
    data: Prisma.ErpSalesOrderUncheckedUpdateManyInput,
): Promise<SalesOrderRow> {
    const { order } = await readSalesOrderInTx(db, ctx, orderId);
    if (order.version !== expectedVersion) throw erpStaleVersion('sales order', await salesOrderViewInTx(db, ctx, orderId));
    if (!salesStepAllowed(step, order.status)) {
        throw new ConflictError('The sales order cannot take that step now.', { reason: 'ERP_SALES_ORDER_STATE', status: order.status });
    }
    const moved = await db.erpSalesOrder.updateMany({
        where: { id: order.id, tenantId: ctx.tenantId, version: order.version, status: order.status },
        data: { ...data, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw erpStaleVersion('sales order', await salesOrderViewInTx(db, ctx, orderId));
    return order;
}

/** Confirm a draft: from here on its stock may be reserved and sent. */
export async function confirmErpSalesOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number }): Promise<ErpSalesOrderView> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesOrder', orderId);
    return runInTenantContext(ctx, async (db) => {
        const order = await takeStep(db, ctx, orderId, input.expectedVersion, 'CONFIRM', {
            status: 'CONFIRMED', confirmedByUserId: ctx.userId, confirmedAt: new Date(),
        });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_CONFIRMED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: { category: 'custom', event: 'erp_sales_order_confirmed', orderNumber: order.orderNumber, netMinor: order.netMinor, currency: order.currency },
        });
        return salesOrderViewInTx(db, ctx, orderId);
    });
}

/**
 * Cancel an order nothing is out on, with a reason from the list. Stock held
 * for it is released first, by whoever keeps the warehouse (trigger).
 */
export async function cancelErpSalesOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; cancelCode: string }): Promise<ErpSalesOrderView> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesOrder', orderId);
    if (!(ERP_SALES_CANCEL_CODES as readonly string[]).includes(input.cancelCode)) throw badRequest('A cancellation gives one of the listed reasons.', fieldInvalid('cancelCode'));
    return runStockTx(ctx, async (db) => {
        const order = await takeStep(db, ctx, orderId, input.expectedVersion, 'CANCEL', {
            status: 'CANCELLED', cancelCode: input.cancelCode, cancelledByUserId: ctx.userId, cancelledAt: new Date(),
        });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_CANCELLED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: { category: 'custom', event: 'erp_sales_order_cancelled', orderNumber: order.orderNumber, fromStatus: order.status, cancelCode: input.cancelCode },
        });
        return salesOrderViewInTx(db, ctx, orderId);
    });
}
