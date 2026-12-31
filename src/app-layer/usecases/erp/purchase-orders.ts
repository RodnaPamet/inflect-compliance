/**
 * Purchase orders (Inflect Business P25.1b): what the workspace asks one
 * supplier to deliver to one warehouse.
 *
 * A person who buys (`erp_inventory.purchasing`) drafts an order and submits
 * it to a named approver, who gets one task in the shared engine. Somebody
 * else, holding `erp_inventory.approve`, approves exactly what they read (the
 * order's content hash) or returns it to draft with a reason. An order is
 * cancelled while nothing of it has arrived, and closed short once the rest
 * will not come. What arrived is never written here: the stock journal keeps
 * each line's received and returned quantities (`purchase-receipts.ts`).
 *
 * An edit writes a new set of lines under the order's next revision, so a
 * line is written once and every earlier draft stays readable in the
 * database. The rules that cost money when missed are held there too: the
 * second person, the step graph, the frozen content.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import {
    changeModuleTaskInTx,
    createModuleTaskInTx,
    moduleTaskFingerprint,
    moduleTasksChanged,
    readModuleTaskInTx,
} from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { permissionsForMembership } from '@/lib/permissions';
import { dateAsDay, dayAsDate, ERP_DEFAULT_TIME_ZONE, isCalendarDay } from '@/lib/erp/books';
import { ERP_MAX_MINOR } from '@/lib/erp/ledger';
import { erpCurrency } from '@/lib/erp/normalize';
import {
    ERP_PURCHASE_CANCEL_CODES,
    ERP_PURCHASE_CLOSE_CODES,
    ERP_PURCHASE_LINES_MAX,
    ERP_PURCHASE_RETURN_CODES,
    planPurchaseLine,
    purchaseContentHash,
    purchaseLineRemaining,
    purchaseOrderLabel,
    purchaseStepAllowed,
    purchaseTotals,
    type ErpPurchaseOrderStatusCode,
    type PlannedPurchaseLine,
    type PurchaseLineRefusal,
    type PurchaseTerm,
    type PurchaseUnit,
} from '@/lib/erp/purchasing';
import { wrotePurchaseOrder } from '@/lib/erp/purchase-author';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import {
    assertErpInventory,
    assertErpInventoryPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
    recordErpDenial,
    seesPurchasePrices,
    type ErpInventoryKey,
} from './policy';
import { assertStockCommandId } from './stock-journal';

// ─── Shapes ───────────────────────────────────────────────────────────────

export interface ErpPurchaseOrderLineInput {
    itemId: string;
    /** Decimal text in `unitId`, or in the terms' unit when none is named. */
    quantity: string;
    unitId?: string | null;
    /** Decimal text per ordered unit; the supplier's own price when absent. */
    unitPrice?: string | null;
    vatRateBp?: number | null;
}

export interface ErpPurchaseOrderContentInput {
    supplierId: string;
    warehouseId: string;
    /** The supplier's currency when absent. */
    currency?: string | null;
    expectedDay: string;
    lines: ErpPurchaseOrderLineInput[];
}

const orderSelect = {
    id: true, orderNumber: true, supplierId: true, warehouseId: true, currency: true, expectedDay: true, status: true,
    revision: true, revisedByUserId: true, lineCount: true, netMinor: true, contentHash: true, approvalTaskId: true,
    submittedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAt: true,
    decisionCode: true, returnedByUserId: true, returnedAt: true, cancelCode: true, closeCode: true,
    endedByUserId: true, endedAt: true, createdByUserId: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpPurchaseOrderSelect;
type OrderRow = Prisma.ErpPurchaseOrderGetPayload<{ select: typeof orderSelect }>;

const lineSelect = {
    id: true, lineNo: true, itemId: true, supplierSku: true, unitCode: true, quantityText: true, baseQuantity: true,
    unitPrice: true, netMinor: true, vatRateBp: true, receivedQuantity: true, returnedQuantity: true,
} satisfies Prisma.ErpPurchaseOrderLineSelect;
type LineRow = Prisma.ErpPurchaseOrderLineGetPayload<{ select: typeof lineSelect }>;

/**
 * An order without its lines, as a list shows it. Without the prices the
 * content hash goes too: everything else it covers is on the page, so a price
 * could be found by trying.
 */
function purchaseOrderSummary(row: OrderRow, pricesShown: boolean) {
    const { commandHash: _commandHash, expectedDay, netMinor, contentHash, ...rest } = row;
    return {
        ...rest, orderLabel: purchaseOrderLabel(row.orderNumber), expectedDay: dateAsDay(expectedDay),
        pricesShown, netMinor: pricesShown ? netMinor : null, contentHash: pricesShown ? contentHash : null,
    };
}

function lineView(l: LineRow, pricesShown: boolean) {
    const text = {
        baseQuantity: decimalText(l.baseQuantity), receivedQuantity: decimalText(l.receivedQuantity),
        returnedQuantity: decimalText(l.returnedQuantity),
    };
    const prices = { unitPrice: pricesShown ? l.unitPrice : null, netMinor: pricesShown ? l.netMinor : null };
    return { ...l, ...text, ...prices, remainingQuantity: purchaseLineRemaining({ id: l.id, lineNo: l.lineNo, itemId: l.itemId, ...text }) };
}

function orderView(row: OrderRow, lines: LineRow[], pricesShown: boolean) {
    const totals = pricesShown ? purchaseTotals(lines) : null;
    return {
        ...purchaseOrderSummary(row, pricesShown),
        vatMinor: totals?.vatMinor ?? null, grossMinor: totals?.grossMinor ?? null, byRate: totals?.byRate ?? null,
        lines: lines.map((l) => lineView(l, pricesShown)),
    };
}

/** A stored decimal as canonical text: no exponent, no trailing zero. */
function decimalText(value: Prisma.Decimal): string {
    return value.toFixed();
}

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

// ─── Reading ──────────────────────────────────────────────────────────────

async function readLines(db: PrismaTx, ctx: RequestContext, order: { id: string; revision: number }): Promise<LineRow[]> {
    return db.erpPurchaseOrderLine.findMany({
        where: { tenantId: ctx.tenantId, orderId: order.id, revision: order.revision },
        orderBy: { lineNo: 'asc' }, take: ERP_PURCHASE_LINES_MAX, select: lineSelect,
    });
}

/** An order and its current lines, or a 404. */
export async function readPurchaseOrderInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<{ order: OrderRow; lines: LineRow[] }> {
    const order = isErpRecordId(orderId)
        ? await db.erpPurchaseOrder.findFirst({ where: { id: orderId, tenantId: ctx.tenantId }, select: orderSelect })
        : null;
    if (!order) throw notFound('Purchase order not found.');
    return { order, lines: await readLines(db, ctx, order) };
}

/** The most deliveries and returns an order names; the rest are in the stock journal's list. */
const ORDER_MOVEMENTS_MAX = 100;

/**
 * What came in on an order and went back, newest first, each with what it did
 * to the order's lines in base units. An undone one stays, and says so.
 */
async function readOrderMovements(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const rows = await db.erpStockMovement.findMany({
        where: { tenantId: ctx.tenantId, sourceKind: 'PURCHASE_ORDER', sourceId: orderId },
        orderBy: { movementNumber: 'desc' }, take: ORDER_MOVEMENTS_MAX + 1,
        select: {
            id: true, movementNumber: true, kind: true, occurredAt: true, recordedAt: true, documentRef: true, createdByUserId: true,
            reversedBy: { select: { id: true }, take: 1 },
        },
    });
    const shown = rows.slice(0, ORDER_MOVEMENTS_MAX);
    const sums = shown.length === 0 ? [] : await db.erpStockMovementLine.groupBy({
        by: ['movementId', 'sourceLineId'],
        where: { tenantId: ctx.tenantId, movementId: { in: shown.map((r) => r.id) } },
        _sum: { onHandDelta: true }, orderBy: [{ movementId: 'asc' }, { sourceLineId: 'asc' }],
    });
    return {
        moreReceipts: rows.length > shown.length,
        receipts: shown.map(({ reversedBy, ...r }) => ({
            ...r,
            undoneByMovementId: reversedBy[0]?.id ?? null,
            lines: sums.filter((x) => x.movementId === r.id).map((x) => ({ orderLineId: x.sourceLineId, quantity: x._sum.onHandDelta?.abs().toFixed() ?? '0' })),
        })),
    };
}

/** An order as every read and step answers it: its lines, and what came in and went back on it. */
export async function purchaseOrderViewInTx(db: PrismaTx, ctx: RequestContext, orderId: string) {
    const { order, lines } = await readPurchaseOrderInTx(db, ctx, orderId);
    return { ...orderView(order, lines, seesPurchasePrices(ctx)), ...(await readOrderMovements(db, ctx, orderId)) };
}
export type ErpPurchaseOrderView = Awaited<ReturnType<typeof purchaseOrderViewInTx>>;

/**
 * Hold an order's row. A caller that also moves stock takes the items' locks
 * first (`stock-journal.ts` states the order).
 */
export async function lockPurchaseOrderInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<void> {
    await db.$queryRawUnsafe<{ id: string }[]>(
        'SELECT "id" FROM "ErpPurchaseOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, orderId,
    );
}

/** The hash of what the stored rows say now. */
function storedContentHash(order: OrderRow, lines: LineRow[]): string {
    return purchaseContentHash({
        orderNumber: order.orderNumber, supplierId: order.supplierId, warehouseId: order.warehouseId, currency: order.currency,
        expectedDay: dateAsDay(order.expectedDay), lines: lines.map((l) => ({ ...l, baseQuantity: decimalText(l.baseQuantity) })),
    });
}

// ─── Writing what an order says ───────────────────────────────────────────

const fieldInvalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });

/** One sentence per refusal of a line, each naming the line. */
function refuseLine(refusal: PurchaseLineRefusal, lineNo: number): never {
    const details = { reason: `ERP_PURCHASE_LINE_${refusal}`, lineNo };
    switch (refusal) {
        case 'QUANTITY_INVALID': throw badRequest('An ordered quantity is a positive number with at most six decimals.', details);
        case 'UNIT_NOT_ORDERABLE': throw badRequest('The item is ordered in its own unit or one with a conversion in use.', details);
        case 'QUANTITY_TOO_FINE': throw badRequest('The quantity is finer than the unit or the item’s own unit allows.', details);
        case 'BELOW_MINIMUM': throw badRequest('The quantity is below the supplier’s minimum for the item.', details);
        case 'PRICE_REQUIRED': throw badRequest('The supplier has no price for the item in this unit and currency. Enter one.', details);
        case 'PRICE_INVALID': throw badRequest('A unit price is a number that is not negative, with at most six decimals.', details);
        case 'VAT_RATE_INVALID': throw badRequest('A VAT rate is 0 to 10000 basis points.', details);
        case 'AMOUNT_TOO_LARGE': throw badRequest('The line comes to more than an order can hold.', details);
    }
}

interface CleanContent {
    supplierId: string;
    warehouseId: string;
    currency: string | null;
    expectedDay: string;
    lines: Array<{ itemId: string; quantity: string; unitId: string | null; unitPrice: string | null; vatRateBp: number | null }>;
}

function cleanContent(input: ErpPurchaseOrderContentInput): CleanContent {
    if (!isErpRecordId(input.supplierId)) throw badRequest('Choose a supplier in use.', fieldInvalid('supplierId'));
    if (!isErpRecordId(input.warehouseId)) throw badRequest('Choose a warehouse that is not archived.', fieldInvalid('warehouseId'));
    if (!isCalendarDay(input.expectedDay)) throw badRequest('The expected day is YYYY-MM-DD.', fieldInvalid('expectedDay'));
    let currency: string | null = null;
    if (input.currency !== undefined && input.currency !== null) {
        currency = erpCurrency(input.currency);
        if (!currency) throw badRequest('A currency is three capital letters.', fieldInvalid('currency'));
    }
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > ERP_PURCHASE_LINES_MAX) {
        throw badRequest('A purchase order has 1 to 100 lines.', fieldInvalid('lines'));
    }
    return {
        supplierId: input.supplierId, warehouseId: input.warehouseId, currency, expectedDay: input.expectedDay,
        lines: input.lines.map((l) => ({
            itemId: l.itemId, quantity: l.quantity, unitId: l.unitId ?? null, unitPrice: l.unitPrice ?? null, vatRateBp: l.vatRateBp ?? null,
        })),
    };
}

interface PricedContent {
    supplierId: string;
    warehouseId: string;
    currency: string;
    expectedDay: string;
    netMinor: number;
    lines: Array<PlannedPurchaseLine & { lineNo: number; itemId: string }>;
}

const unitSelect = { id: true, unitCode: true, quantityDecimals: true, active: true } as const;

/** Price an order's content against the master records as they read now. */
async function priceContent(db: PrismaTx, ctx: RequestContext, c: CleanContent): Promise<PricedContent> {
    const tenantId = ctx.tenantId;
    const supplier = await db.erpSupplier.findFirst({ where: { id: c.supplierId, tenantId, status: 'ACTIVE' }, select: { currency: true } });
    if (!supplier) throw badRequest('Choose a supplier in use.', fieldInvalid('supplierId'));
    const warehouse = await db.erpWarehouse.findFirst({ where: { id: c.warehouseId, tenantId, status: { not: 'ARCHIVED' } }, select: { id: true } });
    if (!warehouse) throw badRequest('Choose a warehouse that is not archived.', fieldInvalid('warehouseId'));
    const currency = c.currency ?? supplier.currency;

    const itemIds = [...new Set(c.lines.map((l) => l.itemId))];
    const items = new Map((await db.erpItem.findMany({
        where: { tenantId, id: { in: itemIds }, status: 'ACTIVE', itemKind: 'GOODS' },
        select: { id: true, vatRateBp: true, unit: { select: unitSelect } }, take: itemIds.length,
    })).map((i) => [i.id, i]));
    const terms = new Map<string, PurchaseTerm>((await db.erpSupplierItemTerm.findMany({
        where: { tenantId, supplierId: c.supplierId, itemId: { in: itemIds }, active: true },
        select: { itemId: true, supplierSku: true, purchaseUnitId: true, minQuantity: true, unitPrice: true, currency: true }, take: itemIds.length,
    })).map((t) => [t.itemId, t]));
    const conversions = new Map<string, Array<{ unit: PurchaseUnit; numerator: number; denominator: number }>>();
    for (const row of await db.erpItemUnitConversion.findMany({
        where: { tenantId, itemId: { in: itemIds }, active: true },
        select: { itemId: true, numerator: true, denominator: true, unit: { select: unitSelect } }, take: 5000,
    })) {
        conversions.set(row.itemId, [...(conversions.get(row.itemId) ?? []), row]);
    }

    const lines = c.lines.map((ask, index) => {
        const lineNo = index + 1;
        const item = items.get(ask.itemId);
        if (!item) throw badRequest('Every line names goods in use.', { reason: 'ERP_PURCHASE_LINE_ITEM_INVALID', lineNo });
        const planned = planPurchaseLine(ask, {
            currency, itemVatRateBp: item.vatRateBp, baseUnit: item.unit,
            conversions: conversions.get(item.id) ?? [], term: terms.get(item.id) ?? null,
        });
        if ('refusal' in planned) refuseLine(planned.refusal, lineNo);
        return { ...planned.line, lineNo, itemId: item.id };
    });
    const { grossMinor, netMinor } = purchaseTotals(lines);
    if (grossMinor > ERP_MAX_MINOR) throw badRequest('The order comes to more than an order can hold.', { reason: 'ERP_PURCHASE_ORDER_TOO_LARGE' });
    return { supplierId: c.supplierId, warehouseId: c.warehouseId, currency, expectedDay: c.expectedDay, netMinor, lines };
}

async function writeLines(db: PrismaTx, ctx: RequestContext, orderId: string, revision: number, priced: PricedContent): Promise<void> {
    await db.erpPurchaseOrderLine.createMany({ data: priced.lines.map((l) => ({ tenantId: ctx.tenantId, orderId, revision, ...l })) });
}

/**
 * Draft an order inside the caller's transaction. The order-number lock is
 * taken here, after every stock and row lock the caller needs. `commandId` is
 * a person's own, or one that starts with `#` for an order another ERP record
 * was turned into (a reorder proposal, P25.1c), which no caller may name.
 */
export async function draftErpPurchaseOrderInTx(
    db: PrismaTx, ctx: RequestContext, input: ErpPurchaseOrderContentInput, commandId: string,
): Promise<{ order: ErpPurchaseOrderView; replayed: boolean }> {
    const content = cleanContent(input);
    const commandHash = erpFingerprint(content);
    // One order at a time takes a number, and a repeated command waits for its first.
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-purchase-order-number:${ctx.tenantId}`);
    const prior = await db.erpPurchaseOrder.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
    if (prior) {
        if (prior.commandHash !== commandHash) {
            throw new ConflictError('This command id was used for another purchase order.', { reason: 'ERP_PURCHASE_ORDER_COMMAND_REUSED' });
        }
        return { order: await purchaseOrderViewInTx(db, ctx, prior.id), replayed: true };
    }
    const priced = await priceContent(db, ctx, content);
    const last = await db.erpPurchaseOrder.aggregate({ where: { tenantId: ctx.tenantId }, _max: { orderNumber: true } });
    const orderNumber = (last._max.orderNumber ?? 0) + 1;
    const row = await db.erpPurchaseOrder.create({
        data: {
            tenantId: ctx.tenantId, orderNumber, supplierId: priced.supplierId, warehouseId: priced.warehouseId,
            currency: priced.currency, expectedDay: dayAsDate(priced.expectedDay), lineCount: priced.lines.length,
            netMinor: priced.netMinor, contentHash: purchaseContentHash({ orderNumber, ...priced }),
            createdByUserId: ctx.userId, commandId, commandHash,
        },
        select: { id: true },
    });
    await writeLines(db, ctx, row.id, 1, priced);
    await logEvent(db, ctx, {
        action: 'ERP_PURCHASE_ORDER_DRAFTED', entityType: 'ErpPurchaseOrder', entityId: row.id,
        detailsJson: audit('erp_purchase_order_drafted', {
            orderNumber, supplierId: priced.supplierId, warehouseId: priced.warehouseId, currency: priced.currency,
            netMinor: priced.netMinor, lineCount: priced.lines.length,
        }),
    });
    return { order: await purchaseOrderViewInTx(db, ctx, row.id), replayed: false };
}

/** Draft an order. The same command answers with the order it wrote. */
export async function createErpPurchaseOrder(ctx: RequestContext, input: ErpPurchaseOrderContentInput & { commandId: string }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpPurchaseOrder');
    const commandId = assertStockCommandId(input.commandId);
    return runInTenantContext(ctx, (db) => draftErpPurchaseOrderInTx(db, ctx, input, commandId));
}

/** The order a step names, at the version and in a status the step admits. */
async function readForStep(
    db: PrismaTx, ctx: RequestContext, orderId: string, expectedVersion: number, step: Parameters<typeof purchaseStepAllowed>[0],
): Promise<{ order: OrderRow; lines: LineRow[] }> {
    const { order, lines } = await readPurchaseOrderInTx(db, ctx, orderId);
    if (order.version !== expectedVersion) throw erpStaleVersion('purchase order', await purchaseOrderViewInTx(db, ctx, order.id));
    if (step === 'CANCEL' && lines.some((l) => !l.receivedQuantity.isZero())) {
        throw new ConflictError('Something was received on this order. Close it instead of cancelling it.', { reason: 'ERP_PURCHASE_ORDER_RECEIVED' });
    }
    if (!purchaseStepAllowed(step, order.status as ErpPurchaseOrderStatusCode)) {
        throw new ConflictError('The purchase order cannot take that step now.', { reason: 'ERP_PURCHASE_ORDER_STATE', status: order.status });
    }
    return { order, lines };
}

/** Move an order from the version it was read at, or refuse it as stale. */
async function moveOrder(db: PrismaTx, ctx: RequestContext, order: OrderRow, data: Prisma.ErpPurchaseOrderUncheckedUpdateManyInput): Promise<void> {
    const moved = await db.erpPurchaseOrder.updateMany({
        where: { id: order.id, tenantId: ctx.tenantId, version: order.version, status: order.status },
        data: { ...data, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw erpStaleVersion('purchase order', await purchaseOrderViewInTx(db, ctx, order.id));
}

/** Rewrite a draft: every field and line, priced again from the terms as they read now. */
export async function updateErpPurchaseOrder(ctx: RequestContext, orderId: string, input: ErpPurchaseOrderContentInput & { expectedVersion: number }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpPurchaseOrder', orderId);
    const content = cleanContent(input);
    return runInTenantContext(ctx, async (db) => {
        const { order } = await readForStep(db, ctx, orderId, input.expectedVersion, 'EDIT');
        const priced = await priceContent(db, ctx, content);
        const contentHash = purchaseContentHash({ orderNumber: order.orderNumber, ...priced });
        await moveOrder(db, ctx, order, {
            supplierId: priced.supplierId, warehouseId: priced.warehouseId, currency: priced.currency,
            expectedDay: dayAsDate(priced.expectedDay), revision: order.revision + 1, revisedByUserId: ctx.userId,
            lineCount: priced.lines.length, netMinor: priced.netMinor, contentHash,
        });
        await writeLines(db, ctx, order.id, order.revision + 1, priced);
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_EDITED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_edited', {
                orderNumber: order.orderNumber, revision: order.revision + 1, supplierId: priced.supplierId, warehouseId: priced.warehouseId,
                netMinorBefore: order.netMinor, netMinor: priced.netMinor, currency: priced.currency, lineCount: priced.lines.length,
            }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
}

// ─── Submission and the second person ─────────────────────────────────────

/** Whether a member may act under a purchasing key now: active, and holding it. Whoever is chosen by it is asked for a seat too (`assertSeatsInTx`). */
export async function memberHoldsErpInventoryKeyInTx(
    db: PrismaTx, ctx: RequestContext, userId: string, key: ErpInventoryKey,
): Promise<boolean> {
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE' },
        select: { role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
    });
    return !!member && permissionsForMembership(member).erp_inventory[key];
}

/**
 * Submit a draft to a named approver, who gets one task about it. The
 * approver is somebody else: neither who wrote the order or its last edit, nor
 * who submits it.
 */
export async function submitErpPurchaseOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; approverUserId: string }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpPurchaseOrder', orderId);
    const approverUserId = input.approverUserId;
    const view = await runInTenantContext(ctx, async (db) => {
        const { order, lines } = await readForStep(db, ctx, orderId, input.expectedVersion, 'SUBMIT');
        const ineligible = badRequest('Choose an approver who may approve purchase orders and neither wrote, last edited nor submits this one.', {
            reason: 'ERP_PURCHASE_APPROVER_INELIGIBLE', field: 'approverUserId',
        });
        if (!isErpRecordId(approverUserId) || approverUserId === ctx.userId || wrotePurchaseOrder(approverUserId, order)
            || !(await memberHoldsErpInventoryKeyInTx(db, ctx, approverUserId, 'approve'))) throw ineligible;
        await assertSeatsInTx(db, ctx, 'ERP', [approverUserId], ineligible);
        const label = purchaseOrderLabel(order.orderNumber);
        const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'workspaceText.erpPurchaseApproval');
        const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
            title: t('title', { order: label }),
            assigneeUserId: approverUserId,
            deadline: { kind: 'DATE', on: dateAsDay(order.expectedDay), timeZone: ERP_DEFAULT_TIME_ZONE },
            links: [{ entityType: 'PURCHASE_ORDER', entityId: order.id }],
            // One task per submission: a returned order is submitted again.
            createKey: `erp:purchase-order:${order.id}:v${order.version}`,
            createFingerprint: moduleTaskFingerprint([order.id, order.version, approverUserId, order.contentHash]),
            auditEvent: 'erp_purchase_order_submitted',
        });
        await moveOrder(db, ctx, order, {
            status: 'SUBMITTED', submittedByUserId: ctx.userId, submittedAt: new Date(), approvalTaskId: task.id,
            decisionCode: null, returnedByUserId: null, returnedAt: null,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_SUBMITTED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_submitted', {
                orderNumber: order.orderNumber, revision: order.revision, netMinor: order.netMinor, currency: order.currency,
                lineCount: lines.length, contentHash: order.contentHash, targetUserId: approverUserId, taskId: task.id,
            }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

/**
 * Settle the task a record opened with its decision. It may have been
 * completed by hand already; the record's own state is what decides, so that
 * is left as it is, and a change beside this one is read once more.
 */
export async function settleErpTaskInTx(db: PrismaTx, ctx: RequestContext, taskId: string | null, status: 'CLOSED' | 'CANCELED'): Promise<void> {
    if (!taskId) return;
    const change = { status, completedAt: status === 'CLOSED' ? new Date() : null };
    const task = await readModuleTaskInTx(db, ctx, 'ERP', taskId);
    if (task.status === 'CLOSED' || task.status === 'CANCELED') return;
    if (await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, change)) return;
    const again = await readModuleTaskInTx(db, ctx, 'ERP', task.id);
    if (again.status === 'CLOSED' || again.status === 'CANCELED') return;
    await changeModuleTaskInTx(db, ctx, 'ERP', again.id, again.version, change);
}

/** Approve exactly what was read: the order's content hash, as a second person. */
export async function approveErpPurchaseOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; expectedContentHash: string }) {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpPurchaseOrder', orderId);
    const view = await runInTenantContext(ctx, async (db) => {
        const peek = await readPurchaseOrderInTx(db, ctx, orderId);
        if (wrotePurchaseOrder(ctx.userId, peek.order) || peek.order.submittedByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpPurchaseOrder', orderId, 'ERP_PURCHASE_ORDER_SECOND_PERSON');
            throw forbidden('A purchase order is approved by a person who neither wrote, last edited nor submitted it.', { reason: 'ERP_PURCHASE_ORDER_SECOND_PERSON' });
        }
        const { order, lines } = await readForStep(db, ctx, orderId, input.expectedVersion, 'APPROVE');
        if (order.contentHash !== input.expectedContentHash) {
            throw new ConflictError('The purchase order is not the one that was read. Read it again before approving it.', {
                reason: 'ERP_PURCHASE_ORDER_CONTENT_CHANGED', latest: await purchaseOrderViewInTx(db, ctx, order.id),
            });
        }
        if (storedContentHash(order, lines) !== order.contentHash) {
            throw new ConflictError('The stored purchase order does not check out.', { reason: 'ERP_PURCHASE_ORDER_ALTERED' });
        }
        await moveOrder(db, ctx, order, { status: 'APPROVED', approvedByUserId: ctx.userId, approvedAt: new Date() });
        await settleErpTaskInTx(db, ctx, order.approvalTaskId, 'CLOSED');
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_APPROVED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_approved', {
                orderNumber: order.orderNumber, revision: order.revision, supplierId: order.supplierId, netMinor: order.netMinor,
                currency: order.currency, contentHash: order.contentHash,
            }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

/** Send a submitted order back to draft, with a reason from the list. */
export async function returnErpPurchaseOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; decisionCode: string }) {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpPurchaseOrder', orderId);
    if (!(ERP_PURCHASE_RETURN_CODES as readonly string[]).includes(input.decisionCode)) throw badRequest('A return gives one of the listed reasons.', fieldInvalid('decisionCode'));
    const view = await runInTenantContext(ctx, async (db) => {
        const { order } = await readForStep(db, ctx, orderId, input.expectedVersion, 'RETURN');
        await moveOrder(db, ctx, order, {
            status: 'DRAFT', submittedByUserId: null, submittedAt: null,
            decisionCode: input.decisionCode, returnedByUserId: ctx.userId, returnedAt: new Date(),
        });
        await settleErpTaskInTx(db, ctx, order.approvalTaskId, 'CLOSED');
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_RETURNED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_returned', {
                orderNumber: order.orderNumber, revision: order.revision, decisionCode: input.decisionCode,
                ...(order.submittedByUserId ? { submittedByUserId: order.submittedByUserId } : {}),
            }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

// ─── Ending an order ──────────────────────────────────────────────────────

/**
 * Whether a bill's match in force names this order. Such an order is closed,
 * never cancelled: a closed one still takes a new match, so a bill whose goods
 * were undone can be judged again; a cancelled one takes none.
 */
export async function purchaseOrderIsMatchedInTx(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<boolean> {
    return (await db.erpBillMatch.findFirst({ where: { tenantId: ctx.tenantId, purchaseOrderId: orderId, live: true }, select: { id: true } })) !== null;
}

/** Cancel an order nothing has arrived on and no bill is matched to, with a reason from the list. */
export async function cancelErpPurchaseOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; cancelCode: string }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpPurchaseOrder', orderId);
    if (!(ERP_PURCHASE_CANCEL_CODES as readonly string[]).includes(input.cancelCode)) throw badRequest('A cancellation gives one of the listed reasons.', fieldInvalid('cancelCode'));
    const view = await runInTenantContext(ctx, async (db) => {
        // A bill is matched under this lock too, so neither slips past the other.
        await lockPurchaseOrderInTx(db, ctx, orderId);
        const { order } = await readForStep(db, ctx, orderId, input.expectedVersion, 'CANCEL');
        if (await purchaseOrderIsMatchedInTx(db, ctx, order.id)) {
            throw new ConflictError('A bill is matched to this order. Close it instead of cancelling it.', { reason: 'ERP_PURCHASE_ORDER_MATCHED' });
        }
        await moveOrder(db, ctx, order, { status: 'CANCELLED', cancelCode: input.cancelCode, endedByUserId: ctx.userId, endedAt: new Date() });
        if (order.status === 'SUBMITTED') await settleErpTaskInTx(db, ctx, order.approvalTaskId, 'CANCELED');
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_CANCELLED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_cancelled', { orderNumber: order.orderNumber, fromStatus: order.status, cancelCode: input.cancelCode }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
    await moduleTasksChanged(ctx);
    return view;
}

/** Close an approved or partly received order whose rest will not come. */
export async function closeErpPurchaseOrder(ctx: RequestContext, orderId: string, input: { expectedVersion: number; closeCode: string }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpPurchaseOrder', orderId);
    if (!(ERP_PURCHASE_CLOSE_CODES as readonly string[]).includes(input.closeCode)) throw badRequest('Closing an order gives one of the listed reasons.', fieldInvalid('closeCode'));
    return runInTenantContext(ctx, async (db) => {
        const { order, lines } = await readForStep(db, ctx, orderId, input.expectedVersion, 'CLOSE');
        await moveOrder(db, ctx, order, { status: 'CLOSED', closeCode: input.closeCode, endedByUserId: ctx.userId, endedAt: new Date() });
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASE_ORDER_CLOSED', entityType: 'ErpPurchaseOrder', entityId: order.id,
            detailsJson: audit('erp_purchase_order_closed', {
                orderNumber: order.orderNumber, fromStatus: order.status, closeCode: input.closeCode,
                notReceived: lines.map((l) => lineView(l, false)).filter((l) => l.remainingQuantity !== '0').map((l) => ({ lineNo: l.lineNo, quantity: l.remainingQuantity })),
            }),
        });
        return purchaseOrderViewInTx(db, ctx, order.id);
    });
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function getErpPurchaseOrder(ctx: RequestContext, orderId: string): Promise<ErpPurchaseOrderView> {
    await assertErpInventory(ctx, 'view', 'ErpPurchaseOrder', orderId);
    return runInTenantContext(ctx, (db) => purchaseOrderViewInTx(db, ctx, orderId));
}

export interface ErpPurchaseOrderListQuery {
    status?: ErpPurchaseOrderStatusCode;
    supplierId?: string;
    warehouseId?: string;
    limit?: number;
    cursor?: string;
}

/** The workspace's orders, newest first, without their lines. */
export async function listErpPurchaseOrders(ctx: RequestContext, query: ErpPurchaseOrderListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpPurchaseOrder');
    const take = erpPageSize(query.limit);
    const rows = await runInTenantContext(ctx, (db) => db.erpPurchaseOrder.findMany({
        where: {
            tenantId: ctx.tenantId,
            ...(query.status ? { status: query.status } : {}),
            ...(query.supplierId ? { supplierId: query.supplierId } : {}),
            ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        select: orderSelect,
    }));
    const page = rows.slice(0, take);
    const pricesShown = seesPurchasePrices(ctx);
    return { items: page.map((row) => purchaseOrderSummary(row, pricesShown)), nextCursor: rows.length > take ? page[page.length - 1].id : null };
}
