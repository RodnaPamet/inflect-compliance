/**
 * Purchase orders (Inflect Business P25.1b), pure: how a line is priced from
 * the supplier's terms and the item's unit conversion, what an order comes to
 * per VAT rate, which step each status admits, the hash an approval names,
 * and how much of an order a delivery may still bring.
 *
 * Quantities are decimal text computed in millionths, money is whole minor
 * units, and nothing here reads a database or a clock. The database holds the
 * same rules where a mistake would cost money (migration 20261223181000).
 *
 * @module lib/erp/purchasing
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '@/lib/canonical-json';
import { ERP_MAX_MINOR } from './ledger';
import {
    BASE_RATIO,
    formatQuantity,
    parseQuantity,
    quantityFitsDecimals,
    quantityOf,
    toBaseQuantity,
    type UnitRatio,
} from './quantity';
import { priceSale } from './routing';

export const ERP_PURCHASE_ORDER_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type ErpPurchaseOrderStatusCode = (typeof ERP_PURCHASE_ORDER_STATUSES)[number];

/** Why an approver sends an order back, a closed list (a CHECK holds the same). */
export const ERP_PURCHASE_RETURN_CODES = ['WRONG_PRICE', 'WRONG_QUANTITY', 'WRONG_SUPPLIER', 'MISSING_DETAIL', 'OTHER'] as const;
export type ErpPurchaseReturnCode = (typeof ERP_PURCHASE_RETURN_CODES)[number];

/** Why an order is cancelled, a closed list (a CHECK holds the same). */
export const ERP_PURCHASE_CANCEL_CODES = ['NOT_NEEDED', 'SUPPLIER_CANNOT_DELIVER', 'DUPLICATE', 'ENTERED_IN_ERROR', 'OTHER'] as const;
export type ErpPurchaseCancelCode = (typeof ERP_PURCHASE_CANCEL_CODES)[number];

/** Why the rest of an order will not come, a closed list (a CHECK holds the same). */
export const ERP_PURCHASE_CLOSE_CODES = ['SUPPLIER_SHORT', 'NOT_NEEDED', 'OTHER'] as const;
export type ErpPurchaseCloseCode = (typeof ERP_PURCHASE_CLOSE_CODES)[number];

export const ERP_PURCHASE_LINES_MAX = 100;

export type ErpPurchaseStep = 'EDIT' | 'SUBMIT' | 'APPROVE' | 'RETURN' | 'CANCEL' | 'CLOSE';

const STEP_FROM: Record<ErpPurchaseStep, readonly ErpPurchaseOrderStatusCode[]> = {
    EDIT: ['DRAFT'],
    SUBMIT: ['DRAFT'],
    APPROVE: ['SUBMITTED'],
    RETURN: ['SUBMITTED'],
    CANCEL: ['DRAFT', 'SUBMITTED', 'APPROVED'],
    CLOSE: ['APPROVED', 'PARTIALLY_RECEIVED'],
};

/** Whether a person may take this step from here. Receiving is the stock journal's. */
export function purchaseStepAllowed(step: ErpPurchaseStep, from: ErpPurchaseOrderStatusCode): boolean {
    return STEP_FROM[step].includes(from);
}

/** `7` → `PO-0007`, as an order is printed. */
export function purchaseOrderLabel(orderNumber: number): string {
    return `PO-${String(orderNumber).padStart(4, '0')}`;
}

const ZERO = BigInt(0);
const TWO = BigInt(2);
/** Quantity and price are both in millionths; a minor unit is a hundredth. */
const PRICE_SCALE = BigInt(10_000_000_000);

/** What a line comes to: quantity times unit price, half up to the minor unit. */
export function purchaseLineNet(quantityMicros: bigint, unitPriceMicros: bigint): bigint {
    return (quantityMicros * unitPriceMicros * TWO + PRICE_SCALE) / (PRICE_SCALE * TWO);
}

// ─── Pricing a line ───────────────────────────────────────────────────────

export interface PurchaseUnit {
    readonly id: string;
    readonly unitCode: string;
    readonly quantityDecimals: number;
    readonly active: boolean;
}

/** What a supplier offers an item for, as its terms read now. */
export interface PurchaseTerm {
    readonly supplierSku: string | null;
    readonly purchaseUnitId: string;
    readonly minQuantity: string;
    readonly unitPrice: string;
    readonly currency: string;
}

export interface PurchaseLineAsk {
    readonly quantity: string;
    /** The unit it is ordered in; without one, the terms' unit, else the item's own. */
    readonly unitId?: string | null;
    /** Per ordered unit; without one, the terms' price. */
    readonly unitPrice?: string | null;
    /** Without one, the item's rate. */
    readonly vatRateBp?: number | null;
}

export interface PurchaseLineFacts {
    readonly currency: string;
    readonly itemVatRateBp: number;
    readonly baseUnit: PurchaseUnit;
    /** Every unit the item can be ordered in beside its own, with its conversion in force. */
    readonly conversions: ReadonlyArray<{ readonly unit: PurchaseUnit; readonly numerator: number; readonly denominator: number }>;
    /** The supplier's active terms for the item. */
    readonly term: PurchaseTerm | null;
}

export interface PlannedPurchaseLine {
    readonly supplierSku: string | null;
    readonly unitCode: string;
    readonly quantityText: string;
    /** In the item's base unit, canonical decimal text. */
    readonly baseQuantity: string;
    readonly unitPrice: string;
    readonly netMinor: number;
    readonly vatRateBp: number;
}

export type PurchaseLineRefusal =
    | 'QUANTITY_INVALID'
    | 'UNIT_NOT_ORDERABLE'
    | 'QUANTITY_TOO_FINE'
    | 'BELOW_MINIMUM'
    | 'PRICE_REQUIRED'
    | 'PRICE_INVALID'
    | 'VAT_RATE_INVALID'
    | 'AMOUNT_TOO_LARGE';

/**
 * One line, priced: the unit it is ordered in, the same quantity in the
 * item's base unit (exact, or refused), and what it comes to. A term's price
 * is used only in the term's own unit and currency; anything else needs a
 * typed price. An order below the supplier's minimum is refused.
 */
export function planPurchaseLine(ask: PurchaseLineAsk, facts: PurchaseLineFacts): { line: PlannedPurchaseLine } | { refusal: PurchaseLineRefusal } {
    const asked = parseQuantity(ask.quantity);
    if (!asked.ok) return { refusal: 'QUANTITY_INVALID' };

    const ways: Array<{ unit: PurchaseUnit } & UnitRatio> = [
        { unit: facts.baseUnit, ...BASE_RATIO }, ...facts.conversions.filter((c) => c.unit.id !== facts.baseUnit.id),
    ];
    const unitId = ask.unitId ?? facts.term?.purchaseUnitId ?? facts.baseUnit.id;
    const way = ways.find((w) => w.unit.id === unitId);
    if (!way || !way.unit.active) return { refusal: 'UNIT_NOT_ORDERABLE' };
    if (!quantityFitsDecimals(asked.micro, way.unit.quantityDecimals)) return { refusal: 'QUANTITY_TOO_FINE' };
    const base = toBaseQuantity(asked.micro, way, facts.baseUnit.quantityDecimals);
    if (!base.ok) return { refusal: base.failure === 'OUT_OF_RANGE' ? 'QUANTITY_INVALID' : 'QUANTITY_TOO_FINE' };

    const term = facts.term;
    const termWay = term ? ways.find((w) => w.unit.id === term.purchaseUnitId) : undefined;
    // Compared without dividing: base < least * numerator / denominator.
    if (term && termWay && base.micro * BigInt(termWay.denominator) < quantityOf(term.minQuantity) * BigInt(termWay.numerator)) {
        return { refusal: 'BELOW_MINIMUM' };
    }

    const typed = ask.unitPrice ?? null;
    const offered = term && term.purchaseUnitId === way.unit.id && term.currency === facts.currency ? term.unitPrice : null;
    if (typed === null && offered === null) return { refusal: 'PRICE_REQUIRED' };
    const price = parseQuantity(typed ?? offered, { allow: 'NOT_NEGATIVE' });
    if (!price.ok) return { refusal: 'PRICE_INVALID' };

    const vatRateBp = ask.vatRateBp ?? facts.itemVatRateBp;
    if (!Number.isInteger(vatRateBp) || vatRateBp < 0 || vatRateBp > 10_000) return { refusal: 'VAT_RATE_INVALID' };

    const net = purchaseLineNet(asked.micro, price.micro);
    if (net > BigInt(ERP_MAX_MINOR)) return { refusal: 'AMOUNT_TOO_LARGE' };
    return {
        line: {
            supplierSku: term?.supplierSku ?? null,
            unitCode: way.unit.unitCode,
            quantityText: asked.text,
            baseQuantity: base.text,
            unitPrice: price.text,
            netMinor: Number(net),
            vatRateBp,
        },
    };
}

/** What an order comes to, and each VAT rate's own figures. VAT is rounded per line, as on ERP's sales. */
export function purchaseTotals(lines: ReadonlyArray<{ readonly netMinor: number; readonly vatRateBp: number }>) {
    return priceSale(lines.map((l) => ({ label: '-', netMinor: l.netMinor, vatRateBp: l.vatRateBp })));
}

// ─── What an approval binds to ────────────────────────────────────────────

export interface PurchaseContent {
    readonly orderNumber: number;
    readonly supplierId: string;
    readonly warehouseId: string;
    readonly currency: string;
    readonly expectedDay: string;
    readonly lines: ReadonlyArray<PlannedPurchaseLine & { readonly lineNo: number; readonly itemId: string }>;
}

/** SHA-256 of everything an order says. An approval names it, so it approves what was read. */
export function purchaseContentHash(c: PurchaseContent): string {
    const content = {
        domain: 'inflect-erp-purchase-order/1',
        orderNumber: c.orderNumber,
        supplierId: c.supplierId,
        warehouseId: c.warehouseId,
        currency: c.currency,
        expectedDay: c.expectedDay,
        lines: [...c.lines].sort((a, b) => a.lineNo - b.lineNo).map((l) => ({
            lineNo: l.lineNo,
            itemId: l.itemId,
            supplierSku: l.supplierSku,
            unitCode: l.unitCode,
            quantityText: l.quantityText,
            baseQuantity: l.baseQuantity,
            unitPrice: l.unitPrice,
            netMinor: l.netMinor,
            vatRateBp: l.vatRateBp,
        })),
    };
    return createHash('sha256').update(canonicalJson(content), 'utf8').digest('hex');
}

// ─── Receiving ────────────────────────────────────────────────────────────

/** A line as the stock journal left it; every quantity in the item's base unit. */
export interface PurchaseLineProgress {
    readonly id: string;
    readonly lineNo: number;
    readonly itemId: string;
    readonly baseQuantity: string;
    readonly receivedQuantity: string;
    readonly returnedQuantity: string;
}

/** What was kept: received, less what went back to the supplier. */
function kept(line: PurchaseLineProgress): bigint {
    return quantityOf(line.receivedQuantity) - quantityOf(line.returnedQuantity);
}

/** What is still to come on a line (never below zero), as decimal text. */
export function purchaseLineRemaining(line: PurchaseLineProgress): string {
    const left = quantityOf(line.baseQuantity) - kept(line);
    return formatQuantity(left > ZERO ? left : ZERO);
}

/** The status an approved order has for what has arrived, as the database derives it. */
export function purchaseReceivingStatus(lines: readonly PurchaseLineProgress[]): 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' {
    if (lines.length > 0 && lines.every((l) => kept(l) >= quantityOf(l.baseQuantity))) return 'RECEIVED';
    return lines.some((l) => quantityOf(l.receivedQuantity) > ZERO) ? 'PARTIALLY_RECEIVED' : 'APPROVED';
}

export interface PurchaseReceiptAsk {
    readonly lineId: string;
    /** In the item's base unit. One line may be named several times, once per lot or bin. */
    readonly quantity: string;
}

export interface PlannedReceiptLine {
    readonly lineId: string;
    readonly lineNo: number;
    readonly itemId: string;
    /** This delivery's quantity for the line, all its entries together. */
    readonly quantity: string;
    readonly remainingBefore: string;
    readonly remainingAfter: string;
    /** How much more than was ordered is kept, within the policy; `0` otherwise. */
    readonly over: string;
}

export type PurchaseReceiptRefusal =
    | { readonly code: 'ORDER_NOT_RECEIVABLE' }
    | { readonly code: 'NOTHING_DELIVERED' }
    | { readonly code: 'LINE_UNKNOWN' | 'QUANTITY_INVALID'; readonly lineId: string }
    | { readonly code: 'OVER_RECEIPT'; readonly lineId: string; readonly lineNo: number; readonly remaining: string; readonly most: string };

/**
 * What a delivery would do to an order, decided before anything is posted:
 * which lines it brings, how much remains on each, and whether any line would
 * keep more than was ordered plus the policy's tolerance (refused, never
 * trimmed); the refusal says the most the line still takes.
 */
export function planPurchaseReceipt(
    order: { readonly status: ErpPurchaseOrderStatusCode; readonly lines: readonly PurchaseLineProgress[] },
    delivered: readonly PurchaseReceiptAsk[],
    quantityToleranceBp: number,
): { lines: PlannedReceiptLine[]; statusAfter: 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' } | { refusal: PurchaseReceiptRefusal } {
    if (order.status !== 'APPROVED' && order.status !== 'PARTIALLY_RECEIVED') return { refusal: { code: 'ORDER_NOT_RECEIVABLE' } };
    if (delivered.length === 0) return { refusal: { code: 'NOTHING_DELIVERED' } };

    const byId = new Map(order.lines.map((l) => [l.id, l]));
    const sums = new Map<string, bigint>();
    for (const d of delivered) {
        if (!byId.has(d.lineId)) return { refusal: { code: 'LINE_UNKNOWN', lineId: d.lineId } };
        const quantity = parseQuantity(d.quantity);
        if (!quantity.ok) return { refusal: { code: 'QUANTITY_INVALID', lineId: d.lineId } };
        sums.set(d.lineId, (sums.get(d.lineId) ?? ZERO) + quantity.micro);
    }

    const planned: PlannedReceiptLine[] = [];
    for (const line of [...order.lines].sort((a, b) => a.lineNo - b.lineNo)) {
        const quantity = sums.get(line.id);
        if (quantity === undefined) continue;
        const ordered = quantityOf(line.baseQuantity);
        // Rounded down: the tolerance never admits more than its own share.
        const most = (ordered * BigInt(10_000 + quantityToleranceBp)) / BigInt(10_000);
        const after = kept(line) + quantity;
        if (after > most) {
            const room = most - kept(line);
            return {
                refusal: {
                    code: 'OVER_RECEIPT', lineId: line.id, lineNo: line.lineNo,
                    remaining: purchaseLineRemaining(line), most: formatQuantity(room > ZERO ? room : ZERO),
                },
            };
        }
        planned.push({
            lineId: line.id, lineNo: line.lineNo, itemId: line.itemId, quantity: formatQuantity(quantity),
            remainingBefore: purchaseLineRemaining(line),
            remainingAfter: formatQuantity(after < ordered ? ordered - after : ZERO),
            over: formatQuantity(after > ordered ? after - ordered : ZERO),
        });
    }
    const statusAfter = purchaseReceivingStatus(order.lines.map((l) => ({
        ...l, receivedQuantity: formatQuantity(quantityOf(l.receivedQuantity) + (sums.get(l.id) ?? ZERO)),
    })));
    return { lines: planned, statusAfter };
}

export type SupplierReturnRefusal =
    | { readonly code: 'NOTHING_RETURNED' }
    | { readonly code: 'LINE_UNKNOWN' | 'QUANTITY_INVALID'; readonly lineId: string }
    | { readonly code: 'OVER_RETURN'; readonly lineId: string; readonly lineNo: number; readonly most: string };

/**
 * What goes back to the supplier, decided before anything is posted: never
 * more of a line than was received and is still kept. It is asked of an order
 * in any status: one that is complete or closed still sends goods back, and
 * one nothing arrived on has nothing to send.
 */
export function planSupplierReturn(
    lines: readonly PurchaseLineProgress[],
    returned: readonly PurchaseReceiptAsk[],
): { lines: Array<{ lineId: string; lineNo: number; quantity: string }> } | { refusal: SupplierReturnRefusal } {
    if (returned.length === 0) return { refusal: { code: 'NOTHING_RETURNED' } };
    const byId = new Map(lines.map((l) => [l.id, l]));
    const sums = new Map<string, bigint>();
    for (const r of returned) {
        if (!byId.has(r.lineId)) return { refusal: { code: 'LINE_UNKNOWN', lineId: r.lineId } };
        const quantity = parseQuantity(r.quantity);
        if (!quantity.ok) return { refusal: { code: 'QUANTITY_INVALID', lineId: r.lineId } };
        sums.set(r.lineId, (sums.get(r.lineId) ?? ZERO) + quantity.micro);
    }
    const planned: Array<{ lineId: string; lineNo: number; quantity: string }> = [];
    for (const line of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
        const quantity = sums.get(line.id);
        if (quantity === undefined) continue;
        if (quantity > kept(line)) {
            return { refusal: { code: 'OVER_RETURN', lineId: line.id, lineNo: line.lineNo, most: formatQuantity(kept(line)) } };
        }
        planned.push({ lineId: line.id, lineNo: line.lineNo, quantity: formatQuantity(quantity) });
    }
    return { lines: planned };
}
