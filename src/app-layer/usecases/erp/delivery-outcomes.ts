/**
 * What became of a delivery, and which month it belongs to (Inflect Business
 * P25.3a).
 *
 * Rules a careless edit undoes:
 * - An outcome is recorded once per dispatch and never changed (trigger): a
 *   month's figures rest on it, so a wrong one needs its own decision and has
 *   none here yet.
 * - A month is counted by DELIVERY day in Europe/Sofia, never by the day an
 *   order was placed or paid. An order placed in November and delivered in
 *   December is December's.
 * - An undelivered parcel is a list of its own and is never delivered, and a
 *   customer's return is its own list, on the day the goods came back. No
 *   figure here nets one against another: what a return takes off a month's
 *   total is the accountant's rule.
 * - Nothing is filed, no service is called and no signing credential is asked.
 *   A dispatch with no outcome is counted, never guessed.
 * - What was written down after the month ended is in the lists like anything
 *   else, and is named again in `recordedLate`: a month read earlier did not
 *   have it. Those entries change no figure, and nothing here says that the
 *   earlier figure was sent to anybody.
 *
 * @module usecases/erp/delivery-outcomes
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay, isPeriodCode, periodBounds } from '@/lib/erp/books';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { ERP_DELIVERY_OUTCOMES, recordedAfterMonth, regimeDaysInMonth, salesOrderLabel, type ErpDeliveryOutcomeCode } from '@/lib/erp/sales-orders';
import { stockDayOf } from '@/lib/erp/stock';
import { runStockTx } from './stock-journal';
import { readOutletInTx } from './outlets';
import { readSalesOrderInTx, salesOrderViewInTx, type ErpSalesOrderView } from './sales-orders';
import { assertErpCommandId, assertErpInventory, erpFingerprint, isErpRecordId, seesSalesPrices } from './policy';

/** The most deliveries, returns or order lines one month's read takes. More is refused, never cut. */
const ATTRIBUTION_MAX = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ─── Recording an outcome ─────────────────────────────────────────────────

const outcomeSelect = {
    id: true, movementId: true, orderId: true, outletId: true, outcome: true, outcomeDay: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpDeliveryOutcomeSelect;

function outcomeView(row: Prisma.ErpDeliveryOutcomeGetPayload<{ select: typeof outcomeSelect }>) {
    return { ...row, outcomeDay: dateAsDay(row.outcomeDay) };
}

export interface RecordErpDeliveryOutcomeInput {
    /** The dispatch this is about. */
    movementId: string;
    outcome: ErpDeliveryOutcomeCode;
    /** The day it was handed over, or came back undelivered; today where left out. */
    outcomeDay?: string | null;
    commandId: string;
}
export interface ErpDeliveryOutcomeAnswer { outcome: ReturnType<typeof outcomeView>; order: ErpSalesOrderView; replayed: boolean }

/** Record what became of one dispatch of an order, once. It moves no stock. */
export async function recordErpDeliveryOutcome(ctx: RequestContext, orderId: string, input: RecordErpDeliveryOutcomeInput): Promise<ErpDeliveryOutcomeAnswer> {
    await assertErpInventory(ctx, 'warehouse', 'ErpSalesOrder', orderId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_DELIVERY_OUTCOMES as readonly string[]).includes(input.outcome)) throw badRequest('A dispatch was delivered or it was not.', { reason: 'ERP_FIELD_INVALID', field: 'outcome' });
    const outcomeDay = input.outcomeDay ?? null;
    if (outcomeDay !== null && !isCalendarDay(outcomeDay)) throw badRequest('A day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'outcomeDay' });
    if (!isErpRecordId(input.movementId)) throw notFound('Dispatch not found.');
    const commandHash = erpFingerprint({ act: 'DELIVERY_OUTCOME', orderId, movementId: input.movementId, outcome: input.outcome, outcomeDay });
    return runStockTx(ctx, async (db) => {
        // The order's row is the lock every outcome and movement of it takes.
        await db.$queryRawUnsafe<{ id: string }[]>('SELECT "id" FROM "ErpSalesOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, orderId);
        const { order } = await readSalesOrderInTx(db, ctx, orderId);
        const prior = await db.erpDeliveryOutcome.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...outcomeSelect, commandHash: true } });
        if (prior) {
            const { commandHash: before, ...row } = prior;
            if (before !== commandHash) throw new ConflictError('This command id was used for another outcome.', { reason: 'ERP_DELIVERY_OUTCOME_COMMAND_REUSED' });
            return { outcome: outcomeView(row), order: await salesOrderViewInTx(db, ctx, orderId), replayed: true };
        }
        const movement = await db.erpStockMovement.findFirst({
            where: { id: input.movementId, tenantId: ctx.tenantId, kind: 'DISPATCH', sourceKind: 'SALES_ORDER', sourceId: orderId }, select: { id: true },
        });
        if (!movement) throw notFound('Dispatch not found.');
        const recorded = await db.erpDeliveryOutcome.findFirst({ where: { tenantId: ctx.tenantId, movementId: movement.id }, select: outcomeSelect });
        if (recorded) {
            throw new ConflictError('What became of this dispatch is already recorded.', { reason: 'ERP_DELIVERY_OUTCOME_RECORDED', outcome: recorded.outcome });
        }
        const row = await db.erpDeliveryOutcome.create({
            data: {
                tenantId: ctx.tenantId, movementId: movement.id, orderId, outletId: order.outletId, outcome: input.outcome,
                outcomeDay: dayAsDate(outcomeDay ?? stockDayOf(new Date())), recordedByUserId: ctx.userId, commandId, commandHash,
            },
            select: outcomeSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_DELIVERY_OUTCOME_RECORDED', entityType: 'ErpSalesOrder', entityId: orderId,
            detailsJson: {
                category: 'custom', event: 'erp_delivery_outcome_recorded', orderNumber: order.orderNumber, movementId: movement.id,
                outcomeId: row.id, outcome: row.outcome, outcomeDay: dateAsDay(row.outcomeDay),
            },
        });
        return { outcome: outcomeView(row), order: await salesOrderViewInTx(db, ctx, orderId), replayed: false };
    });
}

// ─── The month a delivery belongs to ──────────────────────────────────────

export interface AttributedLine {
    lineId: string;
    lineNo: number;
    itemSku: string;
    /** In the item's own unit. */
    quantity: string;
    unitCode: string;
    /** What the order says of the whole line; no part of it is worked out here. */
    orderedQuantity: string;
    /** Null, and `pricesShown` false on the answer, for somebody who reads no selling price. */
    unitPrice: string | null;
    lineNetMinor: number | null;
    vatRateBp: number;
}
export interface AttributedMovement {
    movementId: string;
    movementNumber: number;
    orderId: string;
    orderLabel: string;
    customerOrderRef: string | null;
    orderedDay: string;
    currency: string;
    /** The day it counts on: handed over, brought back, or come back undelivered. */
    day: string;
    lines: AttributedLine[];
}
/** An entry of the month that was written down after the month had ended. */
export interface LateAttributedMovement extends AttributedMovement {
    recordedAt: Date;
    /** The day of `recordedAt` where the stock is kept. */
    recordedDay: string;
}

const movementSelect = {
    id: true, movementNumber: true, sourceId: true, occurredAt: true, recordedAt: true,
    lines: { select: { sourceLineId: true, onHandDelta: true }, take: 1000, orderBy: { lineNo: 'asc' as const } },
} satisfies Prisma.ErpStockMovementSelect;
type MovementRow = Prisma.ErpStockMovementGetPayload<{ select: typeof movementSelect }>;

/** Refuse a month too large to read whole: a cut month would look like a complete one. */
function whole<T>(rows: T[]): T[] {
    if (rows.length > ATTRIBUTION_MAX) throw new ConflictError('The month has more deliveries than one read takes.', { reason: 'ERP_ATTRIBUTION_TOO_LARGE' });
    return rows;
}

/** A movement's quantity per order line: a delivery split over lots is one figure. */
function quantitiesByLine(movement: MovementRow): Map<string, bigint> {
    const zero = BigInt(0);
    const sums = new Map<string, bigint>();
    for (const l of movement.lines) {
        if (!l.sourceLineId) continue;
        const moved = quantityOf(l.onHandDelta);
        sums.set(l.sourceLineId, (sums.get(l.sourceLineId) ?? zero) + (moved < zero ? -moved : moved));
    }
    return sums;
}

/** The movements that belong to this outlet's orders, with their quantities per order line. */
async function attributedInTx(db: PrismaTx, ctx: RequestContext, outletId: string, rows: readonly { movement: MovementRow; day: string }[]): Promise<AttributedMovement[]> {
    const orderIds = [...new Set(rows.flatMap((r) => r.movement.sourceId ?? []))];
    const orders = new Map((await db.erpSalesOrder.findMany({
        where: { tenantId: ctx.tenantId, outletId, id: { in: orderIds } }, take: ATTRIBUTION_MAX,
        select: { id: true, orderNumber: true, customerOrderRef: true, orderedDay: true, currency: true },
    })).map((o) => [o.id, o]));
    const lineIds = [...new Set(rows.flatMap((r) => r.movement.lines.flatMap((l) => l.sourceLineId ?? [])))];
    const lines = new Map(whole(await db.erpSalesOrderLine.findMany({
        where: { tenantId: ctx.tenantId, id: { in: lineIds } }, take: ATTRIBUTION_MAX + 1,
        select: { id: true, lineNo: true, itemId: true, itemSku: true, baseQuantity: true, unitPrice: true, netMinor: true, vatRateBp: true },
    })).map((l) => [l.id, l]));
    const items = new Map((await db.erpItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...new Set([...lines.values()].map((l) => l.itemId))] } }, take: ATTRIBUTION_MAX,
        select: { id: true, unit: { select: { unitCode: true } } },
    })).map((i) => [i.id, i.unit.unitCode]));
    const pricesShown = seesSalesPrices(ctx);
    return rows.flatMap(({ movement, day }) => {
        const order = movement.sourceId ? orders.get(movement.sourceId) : undefined;
        if (!order) return [];
        return [{
            movementId: movement.id, movementNumber: movement.movementNumber, orderId: order.id, orderLabel: salesOrderLabel(order.orderNumber),
            customerOrderRef: order.customerOrderRef, orderedDay: dateAsDay(order.orderedDay), currency: order.currency, day,
            lines: [...quantitiesByLine(movement)].flatMap(([lineId, moved]) => {
                const l = lines.get(lineId);
                return l ? [{
                    lineId, lineNo: l.lineNo, itemSku: l.itemSku, quantity: formatQuantity(moved), unitCode: items.get(l.itemId) ?? '',
                    orderedQuantity: formatQuantity(quantityOf(l.baseQuantity)),
                    unitPrice: pricesShown ? l.unitPrice : null, lineNetMinor: pricesShown ? l.netMinor : null, vatRateBp: l.vatRateBp,
                }] : [];
            }).sort((a, b) => a.lineNo - b.lineNo),
        }];
    }).sort((a, b) => (a.day === b.day ? a.movementNumber - b.movementNumber : a.day < b.day ? -1 : 1));
}

/** Every dispatch of the outlet's orders sent by the end of a day, not reversed, whose outcome nobody recorded, whenever it was sent. */
async function countAwaitingInTx(db: PrismaTx, ctx: RequestContext, outletId: string, day: string): Promise<number> {
    const [row] = await db.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n
           FROM "ErpSalesOrder" o
           JOIN "ErpStockMovement" m ON m."tenantId" = o."tenantId" AND m."sourceKind" = 'SALES_ORDER' AND m."sourceId" = o."id" AND m."kind" = 'DISPATCH'
          WHERE o."tenantId" = $1 AND o."outletId" = $2
            AND (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Sofia')::date <= $3::date
            AND NOT EXISTS (SELECT 1 FROM "ErpDeliveryOutcome" d WHERE d."tenantId" = o."tenantId" AND d."movementId" = m."id")
            AND NOT EXISTS (SELECT 1 FROM "ErpStockMovement" r WHERE r."tenantId" = o."tenantId" AND r."reversesMovementId" = m."id")`,
        ctx.tenantId, outletId, day,
    );
    return row?.n ?? 0;
}

/** The late ones among a month's entries, each with the moment it was written down. */
function lateOf(rows: readonly AttributedMovement[], recorded: ReadonlyMap<string, Date>, endsOn: string): LateAttributedMovement[] {
    return rows.flatMap((row) => {
        const recordedAt = recorded.get(row.movementId);
        return recordedAt && recordedAfterMonth(recordedAt, endsOn) ? [{ ...row, recordedAt, recordedDay: stockDayOf(recordedAt) }] : [];
    });
}

/**
 * What an e-shop in the alternative regime delivered in a month, by the day
 * each delivery was handed over, with customer returns and undelivered
 * parcels beside it. Evidence for whoever prepares the month, not a return.
 */
export async function readErpDeliveryAttribution(ctx: RequestContext, input: { month: string; outletId: string }) {
    await assertErpInventory(ctx, 'view', 'ErpOutlet', input.outletId);
    if (!isPeriodCode(input.month)) throw badRequest('A month is YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'month' });
    const { startsOn, endsOn } = periodBounds(input.month);
    return runInTenantContext(ctx, async (db) => {
        const outlet = await readOutletInTx(db, ctx, input.outletId);
        const days = regimeDaysInMonth({ from: outlet.alternativeRegimeFrom, to: outlet.alternativeRegimeTo }, { from: startsOn, to: endsOn });
        if (outlet.shopId === null || days === null) {
            throw new ConflictError('The outlet is not in the alternative regime in that month.', { reason: 'ERP_OUTLET_NOT_IN_REGIME', month: input.month });
        }
        const outcomes = whole(await db.erpDeliveryOutcome.findMany({
            where: { tenantId: ctx.tenantId, outletId: outlet.id, outcomeDay: { gte: dayAsDate(days.from), lte: dayAsDate(days.to) } },
            orderBy: { outcomeDay: 'asc' }, take: ATTRIBUTION_MAX + 1, select: { movementId: true, outcome: true, outcomeDay: true, recordedAt: true },
        }));
        const dispatched = new Map((await db.erpStockMovement.findMany({
            where: { tenantId: ctx.tenantId, id: { in: outcomes.map((o) => o.movementId) } }, take: ATTRIBUTION_MAX, select: movementSelect,
        })).map((m) => [m.id, m]));
        const ofOutcome = (kind: ErpDeliveryOutcomeCode) => outcomes.flatMap((o) => {
            const movement = dispatched.get(o.movementId);
            return o.outcome === kind && movement ? [{ movement, day: dateAsDay(o.outcomeDay) }] : [];
        });

        // Sofia is two or three hours ahead of UTC: a day either side is read, and the day itself decides.
        const window = { gte: new Date(dayAsDate(days.from).getTime() - DAY_MS), lt: new Date(dayAsDate(days.to).getTime() + 2 * DAY_MS) };
        const inDays = (movement: MovementRow) => {
            const day = stockDayOf(movement.occurredAt);
            return day >= days.from && day <= days.to ? [{ movement, day }] : [];
        };
        const returns = whole(await db.erpStockMovement.findMany({
            where: { tenantId: ctx.tenantId, kind: 'CUSTOMER_RETURN', sourceKind: 'SALES_ORDER', occurredAt: window, reversedBy: { none: {} } },
            orderBy: { movementNumber: 'asc' }, take: ATTRIBUTION_MAX + 1, select: movementSelect,
        })).flatMap(inDays);

        // Midnight UTC of the last day is hours before the month ends in Sofia, so no late row is missed; `lateOf` decides.
        const maybeLate = { gte: dayAsDate(endsOn) };
        const lateDispatches = whole(await db.erpStockMovement.findMany({
            where: { tenantId: ctx.tenantId, kind: 'DISPATCH', sourceKind: 'SALES_ORDER', occurredAt: window, recordedAt: maybeLate, reversedBy: { none: {} } },
            orderBy: { movementNumber: 'asc' }, take: ATTRIBUTION_MAX + 1, select: movementSelect,
        }));
        // A return written down late as well was never in an earlier reading of the month, so undoing it took nothing away.
        const undone = whole(await db.erpStockMovement.findMany({
            where: { tenantId: ctx.tenantId, kind: 'CUSTOMER_RETURN', sourceKind: 'SALES_ORDER', occurredAt: window, reversedBy: { some: { recordedAt: maybeLate } } },
            orderBy: { movementNumber: 'asc' }, take: ATTRIBUTION_MAX + 1,
            select: { ...movementSelect, reversedBy: { take: 1, select: { recordedAt: true } } },
        })).filter((m) => !recordedAfterMonth(m.recordedAt, endsOn));

        const delivered = await attributedInTx(db, ctx, outlet.id, ofOutcome('DELIVERED'));
        const customerReturns = await attributedInTx(db, ctx, outlet.id, returns);
        const undelivered = await attributedInTx(db, ctx, outlet.id, ofOutcome('UNDELIVERED'));
        const outcomeAt = new Map(outcomes.map((o) => [o.movementId, o.recordedAt]));
        const movedAt = (rows: readonly MovementRow[]) => new Map(rows.map((m) => [m.id, m.recordedAt]));
        const late = {
            delivered: lateOf(delivered, outcomeAt, endsOn),
            undelivered: lateOf(undelivered, outcomeAt, endsOn),
            customerReturns: lateOf(customerReturns, movedAt(returns.map((r) => r.movement)), endsOn),
            /** Returns the month had when it ended and has no longer. */
            returnsUndone: lateOf(await attributedInTx(db, ctx, outlet.id, undone.flatMap(inDays)), new Map(undone.flatMap((m) => m.reversedBy.map((r) => [m.id, r.recordedAt] as const))), endsOn),
            /** Goods sent in the month. A dispatch is in no list by itself: its result is. */
            dispatches: lateOf(await attributedInTx(db, ctx, outlet.id, lateDispatches.flatMap(inDays)), movedAt(lateDispatches), endsOn),
        };

        return {
            month: input.month, days, outlet: { id: outlet.id, outletRef: outlet.outletRef, outletLabel: outlet.outletLabel, shopId: outlet.shopId },
            delivered, customerReturns, undelivered,
            /** What was written down after the month ended, already counted above, and what each list held when it ended. */
            recordedLate: {
                monthEndedOn: endsOn, count: Object.values(late).reduce((n, rows) => n + rows.length, 0), ...late,
                atMonthEnd: {
                    delivered: delivered.length - late.delivered.length,
                    customerReturns: customerReturns.length - late.customerReturns.length + late.returnsUndone.length,
                    undelivered: undelivered.length - late.undelivered.length,
                },
            },
            awaitingOutcome: await countAwaitingInTx(db, ctx, outlet.id, days.to),
            /** Never anything else: this read reports to nobody. */
            filed: false as const,
            pricesShown: seesSalesPrices(ctx),
        };
    });
}
export type ErpDeliveryAttribution = Awaited<ReturnType<typeof readErpDeliveryAttribution>>;
