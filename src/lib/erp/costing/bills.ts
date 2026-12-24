/**
 * What supplier bills do to the stock accounts (Inflect Business P26.1).
 *
 * Goods arrive at the order's price against an account for goods received and
 * not billed yet. The bill keeps its own journal, on its own expense account;
 * stock takes the matched amount from there and clears the received account
 * with it. Once everything billed has arrived, whatever the bill cost more or
 * less than the goods came in at goes on the goods.
 *
 * Pure: it compares what the bills say now with what was booked for them, so
 * it may be asked again at any time and answers only the difference.
 *
 * @module lib/erp/costing/bills
 */
import { proportion } from './engine';

const ZERO = BigInt(0);

/** One bill's part of an order line. */
export interface BilledPart {
    matchLineId: string;
    quantity: bigint;
    /** Its net in the book's currency, as the bill's own journal has it. */
    netMinor: number;
    /** The day of the bill's journal. */
    day: string;
    /** The day that journal was reversed, or `null`. */
    reversedOn: string | null;
    expenseAccount: string;
    /** What was cleared for it, and by which entry; `null` where nothing was. */
    cleared: { entryId: string; amountMinor: number; undone: boolean } | null;
}

export interface BilledOrderLine {
    currency: string;
    netMinor: number;
    baseQuantity: bigint;
    /** The day the warehouse came into the books. */
    openingDay: string;
    /** Received before stock was valued here, less what was undone. */
    receivedBefore: bigint;
    /** Received since, less what was undone. What went back to the supplier still counts. */
    receivedSince: bigint;
    /** The part of `receivedSince` that is valued, and at what. */
    valuedQuantity: bigint;
    valuedMinor: number;
    lastReceivedOn: string | null;
    /** The price difference already on the goods. */
    varianceMinor: number;
}

export interface BillPlan {
    clear: { matchLineId: string; amountMinor: number; day: string; expenseAccount: string }[];
    undo: { matchLineId: string; entryId: string; amountMinor: number; day: string; expenseAccount: string }[];
    /** The price difference still to go on the goods. */
    variance: { matchLineId: string; amountMinor: number; day: string } | null;
    /** Billed goods that have not all arrived, or are not all valued. */
    waits: boolean;
}

/** What is left to book for the bills of one order line. `parts` are its bills in order of day. */
export function planOrderLineBills(order: BilledOrderLine, parts: readonly BilledPart[]): BillPlan {
    const plan: BillPlan = { clear: [], undo: [], variance: null, waits: false };
    // Goods that came and were billed before the warehouse was in the books are in its opening value,
    // and stay there when such a bill is taken back: the next bill has the place it gave up.
    let settledBefore = ZERO;
    let givenUp = ZERO;
    let billed = ZERO;
    let billedMinor = 0;
    let last: BilledPart | null = null;
    for (const part of parts) {
        let quantity = part.quantity;
        const openingLeft = part.day < order.openingDay ? order.receivedBefore - settledBefore : ZERO;
        if (part.reversedOn === null) {
            const again = min(quantity, givenUp);
            const inOpening = min(quantity - again, openingLeft);
            givenUp -= again;
            settledBefore += inOpening;
            quantity -= again + inOpening;
        } else if (part.reversedOn >= order.openingDay) {
            const inOpening = min(quantity, openingLeft);
            settledBefore += inOpening;
            givenUp += inOpening;
            quantity -= inOpening;
        }
        const amount = part.quantity === ZERO ? 0 : proportion(part.netMinor, quantity, part.quantity);
        if (part.reversedOn !== null) {
            if (part.cleared && !part.cleared.undone) {
                plan.undo.push({ matchLineId: part.matchLineId, entryId: part.cleared.entryId, amountMinor: part.cleared.amountMinor, day: part.reversedOn, expenseAccount: part.expenseAccount });
                last = part;
            }
            continue;
        }
        if (amount === 0 && quantity === ZERO) continue;
        if (!part.cleared && amount !== 0) plan.clear.push({ matchLineId: part.matchLineId, amountMinor: amount, day: part.day, expenseAccount: part.expenseAccount });
        billed += quantity;
        billedMinor += part.cleared ? part.cleared.amountMinor : amount;
        last = part;
    }
    const about = last ?? parts[parts.length - 1];
    if (!about) return plan;
    const waits = settledBefore + billed > order.receivedBefore + order.receivedSince || order.valuedQuantity !== order.receivedSince;
    if (billed > ZERO && waits) return { ...plan, waits: true };
    const due = (billed === ZERO ? 0 : billedMinor - cameInAt(order, settledBefore, billed, billedMinor)) - order.varianceMinor;
    if (due !== 0) {
        const billDay = about.reversedOn ?? about.day;
        plan.variance = { matchLineId: about.matchLineId, amountMinor: due, day: order.lastReceivedOn !== null && order.lastReceivedOn > billDay ? order.lastReceivedOn : billDay };
    }
    return plan;
}

/** What the units billed came in at: the order's price, or in another currency the cost they were given. */
function cameInAt(order: BilledOrderLine, settledBefore: bigint, billed: bigint, billedMinor: number): number {
    if (order.currency === 'EUR') {
        return proportion(order.netMinor, settledBefore + billed, order.baseQuantity) - proportion(order.netMinor, settledBefore, order.baseQuantity);
    }
    // Goods from before stock was valued here were never given a cost of their own: the bill's stands.
    const before = min(billed, order.receivedBefore - settledBefore);
    const since = billed - before;
    return proportion(billedMinor, before, billed) + (since === ZERO ? 0 : proportion(order.valuedMinor, since, order.valuedQuantity));
}

function min(a: bigint, b: bigint): bigint {
    return a < b ? a : b;
}
