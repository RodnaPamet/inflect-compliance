/**
 * What the ERP purchasing screens share (Inflect Business P25.3d1): the lists
 * they read, the tone of each status, how a quantity, a price and an amount
 * are shown, and how each form becomes the body its route takes.
 *
 * The closed lists below repeat the server's (`purchasing`, `bill-match`),
 * because those modules hash with Node and a browser cannot load them; a unit
 * test holds the two equal. Every figure shown is the server's, except the
 * estimate under a line being typed, which says so. A form is checked here
 * only to spare a round trip: the server checks it again and its refusal is
 * what counts.
 *
 * Client-safe: no server import.
 */
import { minorAsText } from './ledger';
import { parseQuantity, quantityOf, tryQuantity } from './quantity';
import { ERP_REORDER_PROPOSAL_STATUSES, type ErpReorderProposalStatusCode } from './reorder';

export const PURCHASE_ORDER_STATUS_VALUES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export type PurchaseOrderStatusValue = (typeof PURCHASE_ORDER_STATUS_VALUES)[number];
export const PURCHASE_RETURN_CODE_VALUES = ['WRONG_PRICE', 'WRONG_QUANTITY', 'WRONG_SUPPLIER', 'MISSING_DETAIL', 'OTHER'] as const;
export const PURCHASE_CANCEL_CODE_VALUES = ['NOT_NEEDED', 'SUPPLIER_CANNOT_DELIVER', 'DUPLICATE', 'ENTERED_IN_ERROR', 'OTHER'] as const;
export const PURCHASE_CLOSE_CODE_VALUES = ['SUPPLIER_SHORT', 'NOT_NEEDED', 'OTHER'] as const;
export const PURCHASE_LINES_MAX = 100;

export const BILL_MATCH_STATE_VALUES = ['MATCHED', 'WITHIN_TOLERANCE', 'BLOCKED', 'ACCEPTED', 'DISPUTED'] as const;
export type BillMatchStateValue = (typeof BILL_MATCH_STATE_VALUES)[number];
/** The states that keep a bill out of the ledger. */
export const BILL_MATCH_HOLD_VALUES: readonly BillMatchStateValue[] = ['BLOCKED', 'DISPUTED'];
export const BILL_MATCH_FLAG_VALUES = ['QUANTITY', 'PRICE', 'AMOUNT', 'PRIOR_DISPUTE'] as const;
export const BILL_MATCH_ACCEPT_CODE_VALUES = ['QUANTITY_AGREED', 'PRICE_AGREED', 'CHARGE_AGREED', 'SUPPLIER_CREDIT_AGREED', 'OTHER'] as const;
export const BILL_MATCH_DISPUTE_CODE_VALUES = ['QUANTITY_WRONG', 'PRICE_WRONG', 'CHARGE_WRONG', 'GOODS_FAULTY', 'NOT_ORDERED', 'OTHER'] as const;
/** The orders a bill can be compared with. */
export const MATCHABLE_ORDER_STATUSES: readonly PurchaseOrderStatusValue[] = ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'];

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const PURCHASE_ORDER_STATUS_VARIANT: Record<PurchaseOrderStatusValue, Tone> = {
    DRAFT: 'neutral',
    SUBMITTED: 'warning',
    APPROVED: 'info',
    PARTIALLY_RECEIVED: 'info',
    RECEIVED: 'success',
    CLOSED: 'neutral',
    CANCELLED: 'neutral',
};

export const BILL_MATCH_STATE_VARIANT: Record<BillMatchStateValue, Tone> = {
    MATCHED: 'success',
    WITHIN_TOLERANCE: 'success',
    BLOCKED: 'error',
    ACCEPTED: 'success',
    DISPUTED: 'error',
};

export const REORDER_PROPOSAL_STATUS_VARIANT: Record<ErpReorderProposalStatusCode, Tone> = {
    OPEN: 'warning',
    ORDERED: 'success',
    DISMISSED: 'neutral',
};

/** Whether a match keeps its unposted bill out of the ledger: held for a person, or judged on goods that have left the order. */
export function matchHoldsBill(match: { state: string; outdated: boolean }): boolean {
    return match.outdated || (BILL_MATCH_HOLD_VALUES as readonly string[]).includes(match.state);
}

// ─── What the lists read ──────────────────────────────────────────────────

/** Records read per page: the API's cap. */
export const PURCHASING_PAGE_SIZE = 50;

function listPath(resource: string, params: Record<string, string | null | undefined>, cursor?: string | null): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    q.set('limit', String(PURCHASING_PAGE_SIZE));
    if (cursor) q.set('cursor', cursor);
    return `/erp/purchasing/${resource}?${q.toString()}`;
}

/** A value of a closed list, or nothing: an unknown value in a URL is left out. */
export function oneOf<T extends string>(values: readonly T[], asked: string | null | undefined): T | undefined {
    return values.find((v) => v === asked);
}

/** A record id as the API accepts it, or nothing. */
export function recordIdOf(asked: string | null | undefined): string | undefined {
    return asked && asked.length <= 64 ? asked : undefined;
}

export interface PurchaseOrderFilter {
    status?: string | null;
    supplier?: string | null;
    warehouse?: string | null;
}

export function purchaseOrderListPath(filter: PurchaseOrderFilter, cursor?: string | null): string {
    return listPath('orders', {
        status: oneOf(PURCHASE_ORDER_STATUS_VALUES, filter.status), supplierId: recordIdOf(filter.supplier), warehouseId: recordIdOf(filter.warehouse),
    }, cursor);
}

export function reorderProposalListPath(filter: PurchaseOrderFilter, cursor?: string | null): string {
    return listPath('reorder-proposals', {
        status: oneOf(ERP_REORDER_PROPOSAL_STATUSES, filter.status), supplierId: recordIdOf(filter.supplier), warehouseId: recordIdOf(filter.warehouse),
    }, cursor);
}

export interface ActiveFilter {
    supplier?: string | null;
    warehouse?: string | null;
    /** `active` or `retired`; both when absent. */
    use?: string | null;
}

export const PURCHASING_USE_VALUES = ['active', 'retired'] as const;

/** The API's `active` for a filter's `use`. */
export function activeOf(use: string | null | undefined): 'true' | 'false' | undefined {
    return use === 'active' ? 'true' : use === 'retired' ? 'false' : undefined;
}

export function reorderRuleListPath(filter: ActiveFilter, cursor?: string | null): string {
    return listPath('reorder-rules', { supplierId: recordIdOf(filter.supplier), warehouseId: recordIdOf(filter.warehouse), active: activeOf(filter.use) }, cursor);
}

export function supplierTermListPath(filter: ActiveFilter, cursor?: string | null): string {
    return listPath('supplier-terms', { supplierId: recordIdOf(filter.supplier), active: activeOf(filter.use) }, cursor);
}

export function billMatchListPath(filter: { state?: string | null; order?: string | null }, cursor?: string | null): string {
    return listPath('bill-matches', { state: oneOf(BILL_MATCH_STATE_VALUES, filter.state), purchaseOrderId: recordIdOf(filter.order) }, cursor);
}

// ─── How figures are shown ────────────────────────────────────────────────

/** An amount in minor units, in its own currency; a zero is shown as a zero. */
export function purchaseMoneyText(minor: number, currency: string, locale: string): string {
    const text = minorAsText(minor);
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(text));
    } catch {
        return `${text} ${currency}`;
    }
}

/** A unit price, which may have more decimals than an amount, in its own currency. */
export function unitPriceText(price: string, currency: string, locale: string): string {
    const n = Number(price);
    if (!Number.isFinite(n)) return `${price} ${currency}`;
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 6 }).format(n);
    } catch {
        return `${price} ${currency}`;
    }
}

/**
 * A quantity with the locale's decimal mark. The digits are the server's text:
 * nothing is rounded or grouped, so what is read is what is stored.
 */
export function quantityText(quantity: string, locale: string): string {
    return locale.startsWith('bg') ? quantity.replace('.', ',') : quantity;
}

/** An amount with no currency named: a tolerance applies to each bill in the bill's own. */
export function plainAmountText(minor: number, locale: string): string {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(minorAsText(minor)));
}

/** Basis points as a percentage: 250 is 2.5%. */
export function percentText(bp: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(bp / 10_000);
}

export function isPositiveQuantity(quantity: string): boolean {
    return (tryQuantity(quantity) ?? BigInt(0)) > BigInt(0);
}

/** `a` less `b`, never below zero, both being quantities the server returned. */
export function isLess(a: string, b: string): boolean {
    return quantityOf(a) < quantityOf(b);
}

// ─── What a person types ──────────────────────────────────────────────────

/** A decimal as typed, with a comma or a point, and with spaces between the digits; as the API reads it. */
export function decimalInput(text: string): string {
    return text.replace(/\s/g, '').replace(',', '.');
}

/** A percentage as typed, in basis points; null when it is not one between 0 and 100 with two decimals. */
export function basisPointsInput(text: string): number | null {
    const typed = decimalInput(text);
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(typed)) return null;
    const [whole, part = ''] = typed.split('.');
    const bp = Number(whole) * 100 + Number(part.padEnd(2, '0'));
    return bp <= 10_000 ? bp : null;
}

/** An amount as typed, zero included, in minor units; null when it is not one. */
export function minorInput(text: string): number | null {
    const typed = decimalInput(text);
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(typed)) return null;
    const [whole, part = ''] = typed.split('.');
    return Number(whole) * 100 + Number(part.padEnd(2, '0'));
}

/** Basis points or minor units as a form shows them for editing: 250 is "2.5". */
export function hundredthsForInput(value: number): string {
    return minorAsText(value).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

/** What a line being typed would come to, half up to the minor unit; null while it does not read. */
export function estimateLineMinor(quantity: string, unitPrice: string): number | null {
    const q = parseQuantity(decimalInput(quantity));
    const p = parseQuantity(decimalInput(unitPrice), { allow: 'NOT_NEGATIVE' });
    if (!q.ok || !p.ok) return null;
    const scale = BigInt(10_000_000_000);
    const net = (q.micro * p.micro * BigInt(2) + scale) / (scale * BigInt(2));
    return net > BigInt(2_000_000_000) ? null : Number(net);
}

type Built<Body, Missing extends string> = { ok: true; body: Body } | { ok: false; missing: Missing; line?: number };

export interface UnitChoice {
    readonly id: string;
    readonly unitCode: string;
}

/** A supplier's terms for one item, as the order form uses them. */
export interface TermDefaults {
    readonly purchaseUnitId: string;
    readonly minQuantity: string;
    /** Null for somebody who reads no purchase price; nothing is then offered for the line. */
    readonly unitPrice: string | null;
    readonly currency: string;
    readonly leadTimeDays: number;
    readonly purchaseUnit: { readonly unitCode: string };
}

export interface OrderFormLine {
    /** Keeps the row's inputs apart; never sent. */
    readonly key: string;
    readonly itemId: string;
    readonly itemLabel: string;
    /** The item's own unit; null until an item is chosen. */
    readonly baseUnit: UnitChoice | null;
    readonly quantity: string;
    /** Null follows the supplier's terms, else the item's own unit. */
    readonly unit: UnitChoice | null;
    /** Null follows the supplier's terms. */
    readonly unitPrice: string | null;
    /** An existing line's rate, kept on an edit; null takes the item's. */
    readonly vatRateBp: number | null;
}

/** What a line's unit and price are now: the terms' own, until somebody chooses otherwise. */
export function resolveOrderLine(line: OrderFormLine, term: TermDefaults | null, currency: string): { unit: UnitChoice | null; unitPrice: string } {
    const unit = line.unit ?? (term ? { id: term.purchaseUnitId, unitCode: term.purchaseUnit.unitCode } : line.baseUnit);
    const offered = term && unit?.id === term.purchaseUnitId && term.currency === currency ? term.unitPrice ?? '' : '';
    return { unit, unitPrice: line.unitPrice ?? offered };
}

export interface OrderForm {
    readonly supplierId: string | null;
    readonly warehouseId: string | null;
    readonly currency: string;
    readonly expectedDay: string;
    /** Each with its unit and price resolved. */
    readonly lines: ReadonlyArray<{ itemId: string; quantity: string; unit: UnitChoice | null; unitPrice: string; vatRateBp: number | null }>;
}

export type OrderFormMissing = 'supplier' | 'warehouse' | 'expectedDay' | 'currency' | 'lines' | 'item' | 'quantity' | 'price';

export interface OrderBody {
    supplierId: string;
    warehouseId: string;
    currency: string;
    expectedDay: string;
    lines: Array<{ itemId: string; quantity: string; unitId?: string; unitPrice?: string; vatRateBp?: number }>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** An order as the API takes it, or the first thing missing and its line. */
export function purchaseOrderBody(form: OrderForm): Built<OrderBody, OrderFormMissing> {
    if (!form.supplierId) return { ok: false, missing: 'supplier' };
    if (!form.warehouseId) return { ok: false, missing: 'warehouse' };
    if (!DAY.test(form.expectedDay)) return { ok: false, missing: 'expectedDay' };
    const currency = form.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, missing: 'currency' };
    if (form.lines.length === 0) return { ok: false, missing: 'lines' };
    const lines: OrderBody['lines'] = [];
    for (const [index, l] of form.lines.entries()) {
        if (!l.itemId) return { ok: false, missing: 'item', line: index + 1 };
        const quantity = decimalInput(l.quantity);
        if (!parseQuantity(quantity).ok) return { ok: false, missing: 'quantity', line: index + 1 };
        const unitPrice = decimalInput(l.unitPrice);
        if (!parseQuantity(unitPrice, { allow: 'NOT_NEGATIVE' }).ok) return { ok: false, missing: 'price', line: index + 1 };
        lines.push({
            itemId: l.itemId, quantity, unitPrice,
            ...(l.unit ? { unitId: l.unit.id } : {}),
            ...(l.vatRateBp === null ? {} : { vatRateBp: l.vatRateBp }),
        });
    }
    return { ok: true, body: { supplierId: form.supplierId, warehouseId: form.warehouseId, currency, expectedDay: form.expectedDay, lines } };
}

// ─── Goods that arrive or go back ─────────────────────────────────────────

export interface GoodsFormLine {
    readonly orderLineId: string;
    readonly tracking: string;
    readonly expiryTracked: boolean;
    /** In the unit named by `unitId`; empty when none of this line moves. */
    readonly quantity: string;
    readonly unitId: string;
    readonly binId: string;
    readonly lotCode: string;
    readonly expiryDay: string;
    /** One serial number per row or between commas. */
    readonly serials: string;
}

export interface GoodsForm {
    readonly documentRef: string;
    readonly lines: readonly GoodsFormLine[];
}

export type GoodsFormMissing = 'lines' | 'quantity' | 'bin' | 'lot' | 'expiry';

export interface GoodsBody {
    lines: Array<{ orderLineId: string; binId: string; quantity?: string; unitId?: string; lotCode?: string; serialCodes?: string[]; expiryDay?: string }>;
    documentRef?: string;
    commandId: string;
}

/** The serial numbers typed or scanned, in the order they came. */
export function serialCodesOf(text: string): string[] {
    return text.split(/[\n,;]/).map((s) => s.trim()).filter((s) => s !== '');
}

/**
 * What arrived, or what goes back, as the API takes it. A line left empty
 * does not move; an item kept by serial number is counted by its numbers.
 */
export function goodsBody(kind: 'receive' | 'return', form: GoodsForm, commandId: string): Built<GoodsBody, GoodsFormMissing> {
    const lines: GoodsBody['lines'] = [];
    for (const [index, l] of form.lines.entries()) {
        const bySerial = l.tracking === 'SERIAL';
        const serialCodes = bySerial ? serialCodesOf(l.serials) : [];
        const quantity = decimalInput(l.quantity);
        if (bySerial ? serialCodes.length === 0 : quantity === '') continue;
        const line = index + 1;
        if (!bySerial && !parseQuantity(quantity).ok) return { ok: false, missing: 'quantity', line };
        if (!l.binId) return { ok: false, missing: 'bin', line };
        if (l.tracking === 'LOT' && l.lotCode.trim() === '') return { ok: false, missing: 'lot', line };
        const dated = kind === 'receive' && l.expiryTracked;
        if (dated && !DAY.test(l.expiryDay)) return { ok: false, missing: 'expiry', line };
        lines.push({
            orderLineId: l.orderLineId, binId: l.binId,
            ...(bySerial ? { serialCodes } : { quantity, ...(l.unitId ? { unitId: l.unitId } : {}) }),
            ...(l.tracking === 'LOT' ? { lotCode: l.lotCode.trim() } : {}),
            ...(dated ? { expiryDay: l.expiryDay } : {}),
        });
    }
    if (lines.length === 0) return { ok: false, missing: 'lines' };
    const documentRef = form.documentRef.trim();
    return { ok: true, body: { lines, ...(documentRef ? { documentRef } : {}), commandId } };
}

// ─── Matching a bill ──────────────────────────────────────────────────────

export interface MatchFormLine {
    readonly purchaseOrderLineId: string;
    /** What the bill prints, in the unit the order names; both empty when the bill does not name the line. */
    readonly quantity: string;
    readonly net: string;
}

export interface MatchForm {
    readonly billId: string | null;
    readonly purchaseOrderId: string | null;
    readonly expectedRevision: number;
    readonly lines: readonly MatchFormLine[];
    readonly reviewerUserId: string | null;
}

export type MatchFormMissing = 'bill' | 'order' | 'lines' | 'quantity' | 'net';

export interface MatchBody {
    billId: string;
    purchaseOrderId: string;
    expectedRevision: number;
    lines: Array<{ purchaseOrderLineId: string; quantity: string; net: string }>;
    reviewerUserId?: string;
    commandId: string;
}

export function billMatchBody(form: MatchForm, commandId: string): Built<MatchBody, MatchFormMissing> {
    if (!form.billId) return { ok: false, missing: 'bill' };
    if (!form.purchaseOrderId) return { ok: false, missing: 'order' };
    const lines: MatchBody['lines'] = [];
    for (const [index, l] of form.lines.entries()) {
        const quantity = decimalInput(l.quantity);
        const net = decimalInput(l.net);
        if (quantity === '' && net === '') continue;
        if (!parseQuantity(quantity).ok) return { ok: false, missing: 'quantity', line: index + 1 };
        if (minorInput(net) === null) return { ok: false, missing: 'net', line: index + 1 };
        lines.push({ purchaseOrderLineId: l.purchaseOrderLineId, quantity, net });
    }
    if (lines.length === 0) return { ok: false, missing: 'lines' };
    return {
        ok: true,
        body: {
            billId: form.billId, purchaseOrderId: form.purchaseOrderId, expectedRevision: form.expectedRevision, lines,
            ...(form.reviewerUserId ? { reviewerUserId: form.reviewerUserId } : {}), commandId,
        },
    };
}

/** What the typed lines add up to, to be read beside the bill's net; null while one does not read. */
export function matchFormNetMinor(lines: readonly MatchFormLine[]): number | null {
    let sum = 0;
    for (const l of lines) {
        if (decimalInput(l.net) === '') continue;
        const net = minorInput(l.net);
        if (net === null) return null;
        sum += net;
    }
    return sum;
}

// ─── Reorder rules and supplier terms ─────────────────────────────────────

/** The fields of a record whose value differs from the one on screen: a change sends these and nothing else. */
function changedOf<T extends object>(before: T, after: T): Partial<T> {
    return Object.fromEntries(Object.entries(after).filter(([k, v]) => before[k as keyof T] !== v)) as Partial<T>;
}

/** A quantity as typed, in the text the server keeps: "5,50" is "5.5". */
function quantityInput(text: string, allow?: 'NOT_NEGATIVE'): string | null {
    const read = parseQuantity(decimalInput(text), allow ? { allow } : {});
    return read.ok ? read.text : null;
}

export interface ReorderRuleForm {
    readonly itemId: string | null;
    readonly warehouseId: string | null;
    readonly supplierId: string | null;
    readonly reorderPoint: string;
    readonly reorderQuantity: string;
    readonly active: boolean;
}

export type ReorderRuleFormMissing = 'item' | 'warehouse' | 'supplier' | 'point' | 'quantity' | 'nothing';

interface ReorderRuleValues {
    supplierId: string;
    reorderPoint: string;
    reorderQuantity: string;
}

function ruleValues(form: ReorderRuleForm): Built<ReorderRuleValues, ReorderRuleFormMissing> {
    if (!form.supplierId) return { ok: false, missing: 'supplier' };
    const reorderPoint = quantityInput(form.reorderPoint, 'NOT_NEGATIVE');
    if (reorderPoint === null) return { ok: false, missing: 'point' };
    const reorderQuantity = quantityInput(form.reorderQuantity);
    if (reorderQuantity === null) return { ok: false, missing: 'quantity' };
    return { ok: true, body: { supplierId: form.supplierId, reorderPoint, reorderQuantity } };
}

/** A new rule as the API takes it. */
export function reorderRuleBody(form: ReorderRuleForm): Built<ReorderRuleValues & { itemId: string; warehouseId: string }, ReorderRuleFormMissing> {
    if (!form.itemId) return { ok: false, missing: 'item' };
    if (!form.warehouseId) return { ok: false, missing: 'warehouse' };
    const values = ruleValues(form);
    return values.ok ? { ok: true, body: { itemId: form.itemId, warehouseId: form.warehouseId, ...values.body } } : values;
}

/** What changed on a rule, naming the version it was read at. */
export function reorderRuleChange(
    rule: ReorderRuleValues & { active: boolean; version: number }, form: ReorderRuleForm,
): Built<{ expectedVersion: number } & Partial<ReorderRuleValues & { active: boolean }>, ReorderRuleFormMissing> {
    const values = ruleValues(form);
    if (!values.ok) return values;
    const before = { supplierId: rule.supplierId, reorderPoint: rule.reorderPoint, reorderQuantity: rule.reorderQuantity, active: rule.active };
    const changed = changedOf(before, { ...values.body, active: form.active });
    if (Object.keys(changed).length === 0) return { ok: false, missing: 'nothing' };
    return { ok: true, body: { expectedVersion: rule.version, ...changed } };
}

/** The longest lead time the API takes, in days. */
export const LEAD_TIME_MAX_DAYS = 730;

export interface SupplierTermForm {
    readonly supplierId: string | null;
    readonly itemId: string | null;
    readonly supplierSku: string;
    readonly purchaseUnitId: string | null;
    readonly minQuantity: string;
    readonly leadTimeDays: string;
    readonly unitPrice: string;
    readonly currency: string;
    readonly active: boolean;
}

export type SupplierTermFormMissing = 'supplier' | 'item' | 'unit' | 'price' | 'currency' | 'minimum' | 'leadTime' | 'nothing';

interface SupplierTermValues {
    supplierSku: string | null;
    purchaseUnitId: string;
    minQuantity: string;
    leadTimeDays: number;
    unitPrice: string;
    currency: string;
}

function termValues(form: SupplierTermForm): Built<SupplierTermValues, SupplierTermFormMissing> {
    if (!form.purchaseUnitId) return { ok: false, missing: 'unit' };
    const unitPrice = quantityInput(form.unitPrice, 'NOT_NEGATIVE');
    if (unitPrice === null) return { ok: false, missing: 'price' };
    const currency = form.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, missing: 'currency' };
    const minQuantity = quantityInput(form.minQuantity);
    if (minQuantity === null) return { ok: false, missing: 'minimum' };
    const days = form.leadTimeDays.trim();
    if (!/^\d{1,3}$/.test(days) || Number(days) > LEAD_TIME_MAX_DAYS) return { ok: false, missing: 'leadTime' };
    return {
        ok: true,
        body: { supplierSku: form.supplierSku.trim() || null, purchaseUnitId: form.purchaseUnitId, minQuantity, leadTimeDays: Number(days), unitPrice, currency },
    };
}

/** New terms as the API takes them. */
export function supplierTermBody(form: SupplierTermForm): Built<SupplierTermValues & { supplierId: string; itemId: string }, SupplierTermFormMissing> {
    if (!form.supplierId) return { ok: false, missing: 'supplier' };
    if (!form.itemId) return { ok: false, missing: 'item' };
    const values = termValues(form);
    return values.ok ? { ok: true, body: { supplierId: form.supplierId, itemId: form.itemId, ...values.body } } : values;
}

/** What changed on a supplier's terms, naming the version they were read at. */
export function supplierTermChange(
    term: Omit<SupplierTermValues, 'unitPrice'> & { unitPrice: string | null; active: boolean; version: number }, form: SupplierTermForm,
): Built<{ expectedVersion: number } & Partial<SupplierTermValues & { active: boolean }>, SupplierTermFormMissing> {
    const values = termValues(form);
    if (!values.ok) return values;
    const before = {
        supplierSku: term.supplierSku, purchaseUnitId: term.purchaseUnitId, minQuantity: term.minQuantity, leadTimeDays: term.leadTimeDays,
        unitPrice: term.unitPrice ?? '', currency: term.currency, active: term.active,
    };
    const changed = changedOf(before, { ...values.body, active: form.active });
    if (Object.keys(changed).length === 0) return { ok: false, missing: 'nothing' };
    return { ok: true, body: { expectedVersion: term.version, ...changed } };
}
