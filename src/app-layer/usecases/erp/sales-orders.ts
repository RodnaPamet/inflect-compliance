/**
 * ERP's own sales orders (Inflect Business P25.3a): what a customer ordered
 * from one warehouse, with no CRM behind it. Drafted, confirmed, cancelled,
 * closed and read here; its stock is `sales-order-stock.ts`, and what became of each
 * delivery is `delivery-outcomes.ts`.
 *
 * Rules a careless edit undoes:
 * - An order moves no stock and writes no document of account. It reaches an
 *   invoice the way any native order does: finance routes it (`bindErpSource`,
 *   `NATIVE_ORDER`) naming the order's label, and the read here shows those
 *   requests. An invoice in turn moves no stock.
 * - Only a draft changes. An edit writes the whole order again as its next
 *   `revision` with new lines (trigger); the earlier lines stay and are
 *   nobody's, so every read of an order's lines names the current revision.
 *   A confirmed order says one thing to ship and to invoice.
 * - How much of a line went out is the triggers', never a write here.
 * - Every write here takes `erp_inventory.sales`, as a person: an order is a
 *   price agreed with a customer. Reads take `erp_inventory.view`, never say
 *   what the goods cost, and carry the selling price only for whoever sells,
 *   approves or reads the books (`seesSalesPrices`): the person who picks and
 *   packs an order gets null prices and `pricesShown: false`.
 * - Whoever writes an order may confirm it, unless the workspace asks a
 *   second person (`ErpPurchasingPolicy.salesOrderSecondPerson`). The rule is
 *   read in the confirming transaction under the lock a change of it takes
 *   alone, is recorded on the order, and the trigger decides it again.
 * - Closing is for a remainder nobody wants. It is final for holding and
 *   sending, and what was sent may still come back. Its note is encrypted and
 *   is in no audit row.
 *
 * @module usecases/erp/sales-orders
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_MAX_MINOR } from '@/lib/erp/ledger';
import { erpCurrency } from '@/lib/erp/normalize';
import { planPurchaseLine, purchaseTotals, type PlannedPurchaseLine, type PurchaseLineRefusal, type PurchaseUnit } from '@/lib/erp/purchasing';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import {
    ERP_SALES_CANCEL_CODES,
    ERP_SALES_CLOSE_CODES,
    ERP_SALES_CLOSING_NOTE_MAX,
    ERP_SALES_LINES_MAX,
    salesConfirmRefusal,
    salesConfirmRuleOf,
    salesLineFigures,
    salesOrderLabel,
    salesStepAllowed,
    type ErpSalesConfirmRule,
    type ErpSalesOrderStatusCode,
} from '@/lib/erp/sales-orders';
import { salesOrderAffordances, salesOrderDeskInTx, salesOrderListLabelsInTx } from './sales-order-desk';
import { runStockTx } from './stock-journal';
import { cleanStockReference } from './stock-movements';
import { readOutletInTx } from './outlets';
import { readErpPurchasingPolicyInTx } from './supplier-terms';
import {
    assertErpCommandId,
    assertErpInventory,
    assertErpInventoryPerson,
    holdsErpInventoryKey,
    recordErpDenial,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
    seesSalesPrices,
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
    outletShopId: true, orderedDay: true, currency: true, status: true, revision: true, lineCount: true, netMinor: true, revisedByUserId: true,
    confirmedByUserId: true, confirmedAt: true, confirmRule: true, cancelCode: true, cancelledByUserId: true, cancelledAt: true, closeCode: true,
    orderClosingNote: true, closedByUserId: true, closedAt: true, createdByUserId: true, version: true, createdAt: true,
} satisfies Prisma.ErpSalesOrderSelect;
export type SalesOrderRow = Prisma.ErpSalesOrderGetPayload<{ select: typeof orderSelect }>;

const lineSelect = {
    id: true, lineNo: true, itemId: true, itemSku: true, unitCode: true, quantityText: true, baseQuantity: true, unitPrice: true,
    netMinor: true, vatRateBp: true, dispatchedQuantity: true, deliveredQuantity: true, returnedQuantity: true, undeliveredQuantity: true,
} satisfies Prisma.ErpSalesOrderLineSelect;

/** An order as a list shows it. */
function salesOrderSummary(row: SalesOrderRow, pricesShown: boolean) {
    return {
        ...row, orderLabel: salesOrderLabel(row.orderNumber), orderedDay: dateAsDay(row.orderedDay), pricesShown, netMinor: pricesShown ? row.netMinor : null,
    };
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

/** An order and the lines of its current revision, or a 404. */
export async function readSalesOrderInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<{ order: SalesOrderRow; lines: SalesOrderLine[] }> {
    const order = isErpRecordId(orderId)
        ? await db.erpSalesOrder.findFirst({ where: { id: orderId, tenantId: ctx.tenantId }, select: orderSelect })
        : null;
    if (!order) throw notFound('Sales order not found.');
    const lines = await db.erpSalesOrderLine.findMany({
        where: { tenantId: ctx.tenantId, orderId: order.id, revision: order.revision }, orderBy: { lineNo: 'asc' }, take: ERP_SALES_LINES_MAX, select: lineSelect,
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
    const pricesShown = seesSalesPrices(ctx);
    const totals = pricesShown ? purchaseTotals(lines) : null;
    return {
        ...salesOrderSummary(order, pricesShown),
        vatMinor: totals?.vatMinor ?? null, grossMinor: totals?.grossMinor ?? null, byRate: totals?.byRate ?? null,
        lines: lines.map((l) => ({
            ...l, unitPrice: pricesShown ? l.unitPrice : null, netMinor: pricesShown ? l.netMinor : null,
            ...salesLineFigures(l, reserved.get(l.id) ?? BigInt(0), order.status === 'CLOSED'),
        })),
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
                ...m, occurredAt: occurredAt.toISOString(), reversedByMovementId: reversedBy.at(0)?.id ?? null,
                outcome: outcome ? { ...outcome, outcomeDay: dateAsDay(outcome.outcomeDay) } : null,
            };
        }),
    };
}

/**
 * One order with its movements and, for somebody who reads the books, the
 * invoice requests that name it. `invoiceRequests` null is "not yours to
 * read", never "none". `desk` is what a screen needs to act: who and where the
 * ids are, what is held in which lot, and what is still out; `can` is what
 * this person may do to the order as it stands.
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
        return {
            order, movements: await orderMovementsInTx(db, ctx, orderId), invoiceRequests,
            desk: await salesOrderDeskInTx(db, ctx, order), can: salesOrderAffordances(ctx, order, await confirmRuleInTx(db, ctx)),
        };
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
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSalesOrder.findMany({
            where: {
                tenantId: ctx.tenantId, status: query.status, customerId: query.customerId, warehouseId: query.warehouseId,
                outletId: query.outletId, customerOrderRef: query.customerOrderRef,
            },
            orderBy: { orderNumber: 'desc' },
            take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: orderSelect,
        });
        const page = rows.slice(0, take);
        const labels = await salesOrderListLabelsInTx(db, ctx, page);
        const pricesShown = seesSalesPrices(ctx);
        return {
            items: page.map((row) => ({ ...salesOrderSummary(row, pricesShown), ...labels(row) })),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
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

/** The order's own columns and its lines, priced against the records as they read now. */
async function priceOrderInTx(db: PrismaTx, ctx: RequestContext, content: CleanOrder) {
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
    const columns = {
        customerId: content.customerId, warehouseId: content.warehouseId, customerOrderRef: content.customerOrderRef,
        outletId: outlet?.id ?? null, outletRef: outlet?.outletRef ?? null, outletShopId: outlet?.shopId ?? null,
        orderedDay: dayAsDate(content.orderedDay), currency, lineCount: lines.length, netMinor,
    };
    return { columns, lines };
}

/** The lines of one revision, written once: the only place an order's lines are written. */
async function writeLinesInTx(db: PrismaTx, ctx: RequestContext, orderId: string, revision: number, lines: Awaited<ReturnType<typeof priceOrderInTx>>['lines']): Promise<void> {
    await db.erpSalesOrderLine.createMany({ data: lines.map((l) => ({ tenantId: ctx.tenantId, orderId, revision, ...l })) });
}

/** Draft an order. The same command answers with the order it wrote. */
export async function createErpSalesOrder(ctx: RequestContext, input: ErpSalesOrderInput & { commandId: string }) {
    await assertErpInventoryPerson(ctx, 'sales', 'ErpSalesOrder');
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
        const { columns, lines } = await priceOrderInTx(db, ctx, content);
        const last = await db.erpSalesOrder.aggregate({ where: { tenantId: ctx.tenantId }, _max: { orderNumber: true } });
        const orderNumber = (last._max.orderNumber ?? 0) + 1;
        const row = await db.erpSalesOrder.create({
            data: { tenantId: ctx.tenantId, orderNumber, ...columns, createdByUserId: ctx.userId, commandId, commandHash },
            select: { id: true },
        });
        await writeLinesInTx(db, ctx, row.id, 1, lines);
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_DRAFTED', entityType: 'ErpSalesOrder', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_sales_order_drafted', orderNumber, customerId: columns.customerId, warehouseId: columns.warehouseId,
                outletId: columns.outletId, currency: columns.currency, netMinor: columns.netMinor, lineCount: columns.lineCount,
            },
        });
        return { order: await salesOrderViewInTx(db, ctx, row.id), replayed: false };
    });
}

type SalesStep = Parameters<typeof salesStepAllowed>[0];

/** The order as it stands, ready for a step: refused as stale, or because that step is not its next. */
async function readForStep(db: PrismaTx, ctx: RequestContext, orderId: string, expectedVersion: number, step: SalesStep): Promise<SalesOrderRow> {
    const { order } = await readSalesOrderInTx(db, ctx, orderId);
    if (order.version !== expectedVersion) throw erpStaleVersion('sales order', await salesOrderViewInTx(db, ctx, orderId));
    if (!salesStepAllowed(step, order.status)) {
        throw new ConflictError('The sales order cannot take that step now.', { reason: 'ERP_SALES_ORDER_STATE', status: order.status });
    }
    return order;
}

/** Write the step, only from the version it was read at. */
async function moveOrder(db: PrismaTx, ctx: RequestContext, order: SalesOrderRow, data: Prisma.ErpSalesOrderUncheckedUpdateManyInput): Promise<void> {
    const moved = await db.erpSalesOrder.updateMany({
        where: { id: order.id, tenantId: ctx.tenantId, version: order.version, status: order.status },
        data: { ...data, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw erpStaleVersion('sales order', await salesOrderViewInTx(db, ctx, order.id));
}

/**
 * Write a draft again, whole, naming the version it was read at: its next
 * revision, priced as the records read now. A confirmed order is not edited.
 */
export async function updateErpSalesOrder(ctx: RequestContext, orderId: string, input: ErpSalesOrderInput & { expectedVersion: number }): Promise<ErpSalesOrderView> {
    await assertErpInventoryPerson(ctx, 'sales', 'ErpSalesOrder', orderId);
    const content = cleanOrder(input);
    return runInTenantContext(ctx, async (db) => {
        const before = await readForStep(db, ctx, orderId, input.expectedVersion, 'EDIT');
        const { columns, lines } = await priceOrderInTx(db, ctx, content);
        const revision = before.revision + 1;
        await moveOrder(db, ctx, before, { ...columns, revision, revisedByUserId: ctx.userId });
        await writeLinesInTx(db, ctx, orderId, revision, lines);
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_EDITED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: {
                category: 'custom', event: 'erp_sales_order_edited', orderNumber: before.orderNumber, revision, customerId: columns.customerId,
                warehouseId: columns.warehouseId, outletId: columns.outletId, currency: columns.currency, netMinorBefore: before.netMinor,
                netMinor: columns.netMinor, lineCount: columns.lineCount,
            },
        });
        return salesOrderViewInTx(db, ctx, orderId);
    });
}

/** The workspace's rule for confirming a sales order, as it stands. */
async function confirmRuleInTx(db: PrismaTx, ctx: RequestContext): Promise<ErpSalesConfirmRule> {
    return salesConfirmRuleOf((await readErpPurchasingPolicyInTx(db, ctx.tenantId)).salesOrderSecondPerson);
}

/**
 * Confirm a draft: from here on its stock may be reserved and sent. Whoever
 * wrote it may, unless the workspace asks a second person.
 */
export async function confirmErpSalesOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number }): Promise<ErpSalesOrderView> {
    await assertErpInventoryPerson(ctx, 'sales', 'ErpSalesOrder', orderId);
    return runInTenantContext(ctx, async (db) => {
        // Shared: confirmations pass each other, and a change of the rule waits
        // for them (`erp_sales_confirm_rule_lock`) and they for it.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock_shared(hashtext($1))', `erp-sales-confirm-rule:${ctx.tenantId}`);
        const confirmRule = await confirmRuleInTx(db, ctx);
        const order = await readForStep(db, ctx, orderId, input.expectedVersion, 'CONFIRM');
        const refusal = salesConfirmRefusal(confirmRule, { userId: ctx.userId, mayApprove: holdsErpInventoryKey(ctx, 'approve') }, order);
        if (refusal === 'WROTE_IT') {
            await recordErpDenial(ctx, 'ErpSalesOrder', orderId, 'ERP_SALES_ORDER_SECOND_PERSON');
            throw forbidden('This workspace asks a second person to confirm a sales order: somebody who wrote neither it nor its last edit.', { reason: 'ERP_SALES_ORDER_SECOND_PERSON' });
        }
        if (refusal === 'NOT_AN_APPROVER') {
            await recordErpDenial(ctx, 'ErpSalesOrder', orderId, 'ERP_INVENTORY_APPROVE_REQUIRED');
            throw forbidden('This workspace asks an approver to confirm a sales order.', { reason: 'ERP_INVENTORY_APPROVE_REQUIRED' });
        }
        await moveOrder(db, ctx, order, {
            status: 'CONFIRMED', confirmedByUserId: ctx.userId, confirmedAt: new Date(), confirmRule,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_CONFIRMED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: { category: 'custom', event: 'erp_sales_order_confirmed', orderNumber: order.orderNumber, netMinor: order.netMinor, currency: order.currency, revision: order.revision, confirmRule },
        });
        return salesOrderViewInTx(db, ctx, orderId);
    });
}

/**
 * Cancel an order nothing is out on, with a reason from the list. Stock held
 * for it is released first, by whoever keeps the warehouse (trigger).
 */
export async function cancelErpSalesOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; cancelCode: string }): Promise<ErpSalesOrderView> {
    await assertErpInventoryPerson(ctx, 'sales', 'ErpSalesOrder', orderId);
    if (!(ERP_SALES_CANCEL_CODES as readonly string[]).includes(input.cancelCode)) throw badRequest('A cancellation gives one of the listed reasons.', fieldInvalid('cancelCode'));
    return runStockTx(ctx, async (db) => {
        const order = await readForStep(db, ctx, orderId, input.expectedVersion, 'CANCEL');
        await moveOrder(db, ctx, order, {
            status: 'CANCELLED', cancelCode: input.cancelCode, cancelledByUserId: ctx.userId, cancelledAt: new Date(),
        });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_CANCELLED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: { category: 'custom', event: 'erp_sales_order_cancelled', orderNumber: order.orderNumber, fromStatus: order.status, cancelCode: input.cancelCode },
        });
        return salesOrderViewInTx(db, ctx, orderId);
    });
}

export interface CloseErpSalesOrderInput {
    expectedVersion: number;
    closeCode: string;
    /** Required for OTHER. */
    note?: string | null;
    commandId: string;
}

/**
 * Close an order whose remainder nobody wants, with a reason from the list.
 * It holds and sends nothing more, so what is held for it is released first
 * (trigger); what it sent may still come back, and its outcomes be recorded.
 */
export async function closeErpSalesOrder(ctx: RequestContext, orderId: string, input: CloseErpSalesOrderInput): Promise<{ order: ErpSalesOrderView; replayed: boolean }> {
    await assertErpInventoryPerson(ctx, 'sales', 'ErpSalesOrder', orderId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_SALES_CLOSE_CODES as readonly string[]).includes(input.closeCode)) throw badRequest('Closing an order gives one of the listed reasons.', fieldInvalid('closeCode'));
    const note = sanitizePlainText(input.note ?? '').trim() || null;
    if (note !== null && note.length > ERP_SALES_CLOSING_NOTE_MAX) throw badRequest('A closing note is at most 500 characters.', fieldInvalid('note'));
    if (input.closeCode === 'OTHER' && note === null) throw badRequest('Say in a note why the rest is not wanted.', fieldInvalid('note'));
    const commandHash = erpFingerprint({ act: 'SALES_ORDER_CLOSE', orderId, closeCode: input.closeCode, note });
    return runStockTx(ctx, async (db) => {
        // A repeated command waits for its first, and is then answered by it.
        await db.$queryRawUnsafe<{ id: string }[]>('SELECT "id" FROM "ErpSalesOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, orderId);
        const prior = await db.erpSalesOrder.findFirst({ where: { tenantId: ctx.tenantId, closeCommandId: commandId }, select: { id: true, closeCommandHash: true } });
        if (prior) {
            if (prior.closeCommandHash !== commandHash) {
                throw new ConflictError('This command id was used for another sales order.', { reason: 'ERP_SALES_ORDER_COMMAND_REUSED' });
            }
            return { order: await salesOrderViewInTx(db, ctx, prior.id), replayed: true };
        }
        const order = await readForStep(db, ctx, orderId, input.expectedVersion, 'CLOSE');
        await moveOrder(db, ctx, order, {
            status: 'CLOSED', closeCode: input.closeCode, orderClosingNote: note, closedByUserId: ctx.userId, closedAt: new Date(),
            closeCommandId: commandId, closeCommandHash: commandHash,
        });
        const closed = await salesOrderViewInTx(db, ctx, orderId);
        await logEvent(db, ctx, {
            action: 'ERP_SALES_ORDER_CLOSED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: {
                category: 'custom', event: 'erp_sales_order_closed', orderNumber: order.orderNumber, fromStatus: order.status, closeCode: input.closeCode,
                notSent: closed.lines.filter((l) => l.notSentQuantity !== '0').map((l) => ({ lineNo: l.lineNo, quantity: l.notSentQuantity })),
            },
        });
        return { order: closed, replayed: false };
    });
}
