/**
 * Matching a supplier's bill to its purchase order and what came in on it
 * (Inflect Business P25.3b), pure: what each billed line should have cost,
 * how much of it was received and not billed yet, and whether the difference
 * stays within the workspace's tolerances or waits for a second person.
 *
 * Three questions, each with its own tolerance, and none of them hides
 * another:
 *
 * - QUANTITY, per line: everything billed on the order line, this bill and
 *   the ones before it, is at most what was received and kept, plus the
 *   quantity tolerance. A receipt billed twice fails here.
 * - PRICE, per line: what was billed for the quantity differs from the
 *   ordered price by at most the price tolerance, either way.
 * - AMOUNT, for the bill: what the bill asks for beside its order lines
 *   (freight, a rounding) is at most the amount tolerance, either way.
 *
 * A tolerance is rounded against the supplier and compared without dividing.
 * Nothing here reads a database; the migration holds the same rules.
 *
 * @module lib/erp/bill-match
 */
import { ERP_MAX_MINOR } from './ledger';
import { purchaseLineNet } from './purchasing';
import { formatQuantity, parseQuantity, quantityInRange, quantityOf } from './quantity';

export const ERP_BILL_MATCH_STATES = ['MATCHED', 'WITHIN_TOLERANCE', 'BLOCKED', 'ACCEPTED', 'DISPUTED'] as const;
export type ErpBillMatchStateCode = (typeof ERP_BILL_MATCH_STATES)[number];

/** The states whose bill does not post (the trigger on the bill holds the same). */
export const ERP_BILL_MATCH_HOLDS: readonly ErpBillMatchStateCode[] = ['BLOCKED', 'DISPUTED'];

/**
 * Why a match waits for a second person, in the order they are shown.
 * `PRIOR_DISPUTE`: it replaces a disputed match nobody has accepted since, so
 * writing the figures again never ends a dispute.
 */
export const ERP_BILL_MATCH_FLAGS = ['QUANTITY', 'PRICE', 'AMOUNT', 'PRIOR_DISPUTE'] as const;
export type ErpBillMatchFlag = (typeof ERP_BILL_MATCH_FLAGS)[number];

/** Why a second person lets a blocked or disputed bill post, a closed list (a CHECK holds the same). */
export const ERP_BILL_MATCH_ACCEPT_CODES = ['QUANTITY_AGREED', 'PRICE_AGREED', 'CHARGE_AGREED', 'SUPPLIER_CREDIT_AGREED', 'OTHER'] as const;
export type ErpBillMatchAcceptCode = (typeof ERP_BILL_MATCH_ACCEPT_CODES)[number];

/** Why a bill is disputed with its supplier, a closed list (a CHECK holds the same). */
export const ERP_BILL_MATCH_DISPUTE_CODES = ['QUANTITY_WRONG', 'PRICE_WRONG', 'CHARGE_WRONG', 'GOODS_FAULTY', 'NOT_ORDERED', 'OTHER'] as const;
export type ErpBillMatchDisputeCode = (typeof ERP_BILL_MATCH_DISPUTE_CODES)[number];

/** Whether a decision may be taken from here. Only what was held is accepted. */
export function billMatchDecisionAllowed(decision: 'ACCEPT' | 'DISPUTE', from: ErpBillMatchStateCode): boolean {
    return decision === 'ACCEPT' ? ERP_BILL_MATCH_HOLDS.includes(from) : from !== 'DISPUTED';
}

const ZERO = BigInt(0);
const FULL_BP = BigInt(10_000);

export interface BillMatchTolerances {
    readonly quantityToleranceBp: number;
    readonly priceToleranceBp: number;
    readonly amountToleranceMinor: number;
}

/** An order line as the match reads it: ordered figures, the stock journal's, and the other bills'. */
export interface BillMatchOrderLine {
    readonly id: string;
    readonly lineNo: number;
    readonly unitCode: string;
    /** In the ordered unit, canonical decimal text. */
    readonly quantityText: string;
    readonly unitPrice: string;
    /** In the item's base unit, as everything below. */
    readonly baseQuantity: string;
    readonly receivedQuantity: string;
    readonly returnedQuantity: string;
    /** On other bills matched to this order. */
    readonly alreadyBilledQuantity: string;
}

export interface BillMatchAsk {
    readonly purchaseOrderLineId: string;
    /** In the ordered unit, as the bill prints it. */
    readonly quantity: string;
    readonly netMinor: number;
}

export interface PlannedBillMatchLine {
    readonly purchaseOrderLineId: string;
    readonly lineNo: number;
    readonly unitCode: string;
    readonly billedQuantityText: string;
    readonly billedQuantity: string;
    readonly billedNetMinor: number;
    /** What the billed quantity costs at the ordered price. */
    readonly expectedNetMinor: number;
    readonly orderedQuantity: string;
    /** Received, less what went back. */
    readonly receivedQuantity: string;
    readonly alreadyBilledQuantity: string;
    readonly flags: ErpBillMatchFlag[];
}

export interface PlannedBillMatch {
    readonly state: 'MATCHED' | 'WITHIN_TOLERANCE' | 'BLOCKED';
    readonly flags: ErpBillMatchFlag[];
    readonly matchedNetMinor: number;
    readonly lines: PlannedBillMatchLine[];
}

export type BillMatchRefusal =
    | { readonly code: 'NO_LINES' }
    | { readonly code: 'LINE_UNKNOWN' | 'LINE_REPEATED' | 'QUANTITY_INVALID' | 'QUANTITY_TOO_FINE' | 'AMOUNT_INVALID'; readonly purchaseOrderLineId: string };

const abs = (n: number) => (n < 0 ? -n : n);

/**
 * What a bill's lines come to against the order. The state is decided here
 * and nowhere else: a flag blocks, a difference within every tolerance is
 * recorded as one, and MATCHED means there is none at all.
 */
export function planBillMatch(
    bill: { readonly netMinor: number },
    asked: readonly BillMatchAsk[],
    orderLines: readonly BillMatchOrderLine[],
    tolerances: BillMatchTolerances,
    priorDispute: boolean,
): { match: PlannedBillMatch } | { refusal: BillMatchRefusal } {
    if (asked.length === 0) return { refusal: { code: 'NO_LINES' } };
    const byId = new Map(orderLines.map((l) => [l.id, l]));
    const seen = new Set<string>();
    const lines: PlannedBillMatchLine[] = [];
    let differs = false;
    let matchedNetMinor = 0;
    for (const ask of asked) {
        const refuse = (code: Exclude<BillMatchRefusal['code'], 'NO_LINES'>) => ({ refusal: { code, purchaseOrderLineId: ask.purchaseOrderLineId } });
        const line = byId.get(ask.purchaseOrderLineId);
        if (!line) return refuse('LINE_UNKNOWN');
        if (seen.has(line.id)) return refuse('LINE_REPEATED');
        seen.add(line.id);
        const quantity = parseQuantity(ask.quantity);
        if (!quantity.ok) return refuse('QUANTITY_INVALID');
        if (!Number.isInteger(ask.netMinor) || ask.netMinor < 0) return refuse('AMOUNT_INVALID');
        matchedNetMinor += ask.netMinor;
        if (matchedNetMinor > ERP_MAX_MINOR) return refuse('AMOUNT_INVALID');

        // The line's own ratio: its base quantity for its ordered quantity.
        const scaled = quantity.micro * quantityOf(line.baseQuantity);
        const orderedIn = quantityOf(line.quantityText);
        if (scaled % orderedIn !== ZERO) return refuse('QUANTITY_TOO_FINE');
        const billed = scaled / orderedIn;
        const expected = purchaseLineNet(quantity.micro, quantityOf(line.unitPrice));
        if (!quantityInRange(billed) || expected > BigInt(ERP_MAX_MINOR)) return refuse('QUANTITY_INVALID');

        const received = quantityOf(line.receivedQuantity) - quantityOf(line.returnedQuantity);
        const already = quantityOf(line.alreadyBilledQuantity);
        const over = billed + already > received;
        const most = (received * (FULL_BP + BigInt(tolerances.quantityToleranceBp))) / FULL_BP;
        const off = BigInt(ask.netMinor) - expected;
        const offBy = off < ZERO ? -off : off;

        const flags: ErpBillMatchFlag[] = [];
        if (billed + already > most) flags.push('QUANTITY');
        if (offBy * FULL_BP > expected * BigInt(tolerances.priceToleranceBp)) flags.push('PRICE');
        differs ||= over || off !== ZERO;
        lines.push({
            purchaseOrderLineId: line.id, lineNo: line.lineNo, unitCode: line.unitCode,
            billedQuantityText: quantity.text, billedQuantity: formatQuantity(billed),
            billedNetMinor: ask.netMinor, expectedNetMinor: Number(expected),
            orderedQuantity: formatQuantity(quantityOf(line.baseQuantity)), receivedQuantity: formatQuantity(received),
            alreadyBilledQuantity: formatQuantity(already), flags,
        });
    }
    lines.sort((a, b) => a.lineNo - b.lineNo);

    const beside = abs(bill.netMinor - matchedNetMinor);
    const raised = new Set<ErpBillMatchFlag>(lines.flatMap((l) => l.flags));
    if (beside > tolerances.amountToleranceMinor) raised.add('AMOUNT');
    if (priorDispute) raised.add('PRIOR_DISPUTE');
    const flags = ERP_BILL_MATCH_FLAGS.filter((f) => raised.has(f));
    const state = flags.length > 0 ? 'BLOCKED' : differs || beside > 0 ? 'WITHIN_TOLERANCE' : 'MATCHED';
    return { match: { state, flags, matchedNetMinor, lines } };
}
