/**
 * ERP's sales orders (Inflect Business P25.3a): the pure rules. What a line
 * still has to send, which steps an order takes, and which days of a month an
 * outlet's alternative regime covers. Quantities are canonical decimal text
 * at the edges and whole millionths inside (`quantity.ts`).
 */
import { formatQuantity, quantityOf } from './quantity';
import { stockDayOf } from './stock';

export const ERP_SALES_ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED', 'CANCELLED', 'CLOSED'] as const;
export type ErpSalesOrderStatusCode = (typeof ERP_SALES_ORDER_STATUSES)[number];

/** The statuses stock moves in. The trigger `erp_sales_order_apply_line` holds the same. */
export const ERP_SALES_ORDER_OPEN: readonly ErpSalesOrderStatusCode[] = ['CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED'];

/**
 * The statuses what was sent may still come back in. CLOSED holds and sends
 * nothing more, and takes back what it sent; the same trigger holds it.
 */
export const ERP_SALES_ORDER_TAKES_BACK: readonly ErpSalesOrderStatusCode[] = [...ERP_SALES_ORDER_OPEN, 'CLOSED'];

/** Why an order was cancelled; the CHECK `ErpSalesOrder_shape` holds the same list. */
export const ERP_SALES_CANCEL_CODES = ['CUSTOMER_CANCELLED', 'NOT_IN_STOCK', 'DUPLICATE', 'ENTERED_IN_ERROR', 'OTHER'] as const;
export type ErpSalesCancelCode = (typeof ERP_SALES_CANCEL_CODES)[number];

/** Why what was left of an order was not wanted; the CHECK `ErpSalesOrder_close_shape` holds the same list. OTHER says why in a note. */
export const ERP_SALES_CLOSE_CODES = ['NOT_WANTED', 'NOT_AVAILABLE', 'OTHER'] as const;
export type ErpSalesCloseCode = (typeof ERP_SALES_CLOSE_CODES)[number];
export const ERP_SALES_CLOSING_NOTE_MAX = 500;

/** Under which of the workspace's two rules an order is confirmed; the CHECK `ErpSalesOrder_confirm_shape` holds the same. */
export type ErpSalesConfirmRule = 'AUTHOR_ALLOWED' | 'SECOND_PERSON';

export function salesConfirmRuleOf(secondPerson: boolean): ErpSalesConfirmRule {
    return secondPerson ? 'SECOND_PERSON' : 'AUTHOR_ALLOWED';
}

/**
 * Why this person may not confirm the draft under the rule, or null. A second
 * person holds the approver's key and wrote neither the order nor its current
 * revision; the trigger `erp_sales_order_guard` holds the second half.
 */
export function salesConfirmRefusal(
    rule: ErpSalesConfirmRule,
    who: { readonly userId: string; readonly mayApprove: boolean },
    order: { readonly createdByUserId: string; readonly revisedByUserId: string | null },
): 'NOT_AN_APPROVER' | 'WROTE_IT' | null {
    if (rule === 'AUTHOR_ALLOWED') return null;
    if (who.userId === order.createdByUserId || who.userId === order.revisedByUserId) return 'WROTE_IT';
    return who.mayApprove ? null : 'NOT_AN_APPROVER';
}

export const ERP_DELIVERY_OUTCOMES = ['DELIVERED', 'UNDELIVERED'] as const;
export type ErpDeliveryOutcomeCode = (typeof ERP_DELIVERY_OUTCOMES)[number];

export const ERP_SALES_LINES_MAX = 100;

/** An outlet's reference, spelled as `outletRef` on a sales document (P16). */
export const ERP_OUTLET_REF = /^[A-Za-z0-9._:/-]{1,60}$/;
/** An e-shop's НАП number, as typed. */
export const ERP_SHOP_ID = /^[A-Za-z0-9-]{1,40}$/;

const STEPS: Readonly<Record<'EDIT' | 'CONFIRM' | 'CANCEL' | 'CLOSE', readonly ErpSalesOrderStatusCode[]>> = {
    EDIT: ['DRAFT'],
    CONFIRM: ['DRAFT'],
    CANCEL: ['DRAFT', 'CONFIRMED'],
    // An order that sent everything has nothing left to close.
    CLOSE: ['CONFIRMED', 'PARTIALLY_DISPATCHED'],
};

export function salesStepAllowed(step: keyof typeof STEPS, from: ErpSalesOrderStatusCode): boolean {
    return STEPS[step].includes(from);
}

/** `ES-0001`: also how an invoice request names the order (`sourceRef`). */
export function salesOrderLabel(orderNumber: number): string {
    return `ES-${String(orderNumber).padStart(4, '0')}`;
}

// ─── What a line still has to send ────────────────────────────────────────

export interface SalesLineProgress {
    readonly baseQuantity: string;
    readonly dispatchedQuantity: string;
    readonly undeliveredQuantity: string;
}

/** What is left to send: ordered, less what went out and did not come back undelivered. */
export function salesLineOutstanding(line: SalesLineProgress): bigint {
    return quantityOf(line.baseQuantity) - quantityOf(line.dispatchedQuantity) + quantityOf(line.undeliveredQuantity);
}

/**
 * The line's figures for a reader: held for it, still to be sent, and of that
 * what nothing is held for. A closed order sends nothing more: what was left
 * of it is `notSentQuantity`, never outstanding.
 */
export function salesLineFigures(line: SalesLineProgress, reserved: bigint, closed: boolean) {
    const left = salesLineOutstanding(line);
    const outstanding = closed ? BigInt(0) : left;
    return {
        notSentQuantity: formatQuantity(closed ? left : BigInt(0)),
        outstandingQuantity: formatQuantity(outstanding),
        reservedQuantity: formatQuantity(reserved),
        unreservedQuantity: formatQuantity(outstanding - reserved),
    };
}

export interface SalesLineReturns {
    readonly dispatchedQuantity: string;
    readonly deliveredQuantity: string;
    readonly returnedQuantity: string;
    readonly undeliveredQuantity: string;
}

/** What may still come back: from the customer, of what was delivered; undelivered, of what nobody confirmed. */
export function salesLineReturnable(line: SalesLineReturns): { fromCustomer: bigint; undelivered: bigint } {
    const delivered = quantityOf(line.deliveredQuantity);
    return {
        fromCustomer: delivered - quantityOf(line.returnedQuantity),
        undelivered: quantityOf(line.dispatchedQuantity) - delivered - quantityOf(line.undeliveredQuantity),
    };
}

// ─── Taking a part of what is reserved ────────────────────────────────────

export interface HeldReservation {
    readonly id: string;
    readonly open: bigint;
    /** The lot's last good day; null where it has none. */
    readonly expiryDay: string | null;
}

/** The order reservations are taken in: the soonest expiry first, none last, then by id. */
export function byExpiry(a: HeldReservation, b: HeldReservation): number {
    if (a.expiryDay !== b.expiryDay) {
        if (a.expiryDay === null) return 1;
        if (b.expiryDay === null) return -1;
        return a.expiryDay < b.expiryDay ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Take `asked` out of the reservations, soonest expiry first; `missing` is what they do not hold. */
export function takeReserved(held: readonly HeldReservation[], asked: bigint): { uses: { reservationId: string; quantity: string }[]; missing: bigint } {
    const zero = BigInt(0);
    const uses: { reservationId: string; quantity: string }[] = [];
    let missing = asked;
    for (const r of [...held].sort(byExpiry)) {
        if (missing <= zero) break;
        if (r.open <= zero) continue;
        const quantity = r.open < missing ? r.open : missing;
        uses.push({ reservationId: r.id, quantity: formatQuantity(quantity) });
        missing -= quantity;
    }
    return { uses, missing };
}

// ─── The month a delivery belongs to ──────────────────────────────────────

/**
 * The days of the month an outlet's alternative regime covers, or null for
 * none. Days are compared as text: `YYYY-MM-DD` sorts as the calendar does.
 */
export function regimeDaysInMonth(
    regime: { readonly from: string | null; readonly to: string | null },
    month: { readonly from: string; readonly to: string },
): { from: string; to: string } | null {
    if (regime.from === null) return null;
    const from = regime.from > month.from ? regime.from : month.from;
    const to = regime.to !== null && regime.to < month.to ? regime.to : month.to;
    return from <= to ? { from, to } : null;
}

/**
 * Whether something was written down after a month had ended, by the day it
 * was where the stock is kept (Europe/Sofia). Somebody who read the month
 * when it ended did not see it.
 */
export function recordedAfterMonth(recordedAt: Date, monthEndsOn: string): boolean {
    return stockDayOf(recordedAt) > monthEndsOn;
}
