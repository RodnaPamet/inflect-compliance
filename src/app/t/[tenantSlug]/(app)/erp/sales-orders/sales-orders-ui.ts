/**
 * What the sales order screens share (Inflect Business P25.3d2): the paths
 * they read, how they show a figure, and how they build a request from what
 * a person typed. The checks here only spare a round trip; the server checks
 * again and its refusal is what counts.
 *
 * Quantities stay decimal text. Stock is always moved in the item's own unit,
 * so a figure on screen, one typed into a dialog and one in the journal are
 * the same number.
 *
 * Client-safe: no server import.
 */
import type { ErpDeliveryAttribution } from '@/app-layer/usecases/erp/delivery-outcomes';
import type { ErpOutletView } from '@/app-layer/usecases/erp/outlets';
import type { getErpSalesOrder, listErpSalesOrders } from '@/app-layer/usecases/erp/sales-orders';
import { isPeriodText, type Wire } from '@/lib/erp/ledger-ui';
import { minorAsText } from '@/lib/erp/ledger';
import { formatQuantity, parseQuantity, tryQuantity } from '@/lib/erp/quantity';
import { ERP_OUTLET_REF, ERP_SALES_ORDER_STATUSES, ERP_SHOP_ID, salesLineReturnable, type ErpSalesOrderStatusCode } from '@/lib/erp/sales-orders';
import { stockDayOf } from '@/lib/erp/stock';

export type SalesOrderListPage = Wire<Awaited<ReturnType<typeof listErpSalesOrders>>>;
export type SalesOrderListRow = SalesOrderListPage['items'][number];
export type SalesOrderDetail = Wire<Awaited<ReturnType<typeof getErpSalesOrder>>>;
export type SalesOrderScreenLine = SalesOrderDetail['order']['lines'][number];
export type SalesOrderDesk = SalesOrderDetail['desk'];
export type SalesOrderMovementRow = SalesOrderDetail['movements']['items'][number];
export type HeldPlace = SalesOrderDesk['held'][number];
export type OutletRow = Wire<ErpOutletView>;
export interface OutletPage { items: OutletRow[]; nextCursor: string | null }
export type DeliveryMonth = Wire<ErpDeliveryAttribution>;

export const SALES_ORDER_STATUS_VARIANT: Record<ErpSalesOrderStatusCode, 'neutral' | 'info' | 'warning' | 'success'> = {
    DRAFT: 'warning',
    CONFIRMED: 'info',
    PARTIALLY_DISPATCHED: 'info',
    DISPATCHED: 'success',
    CANCELLED: 'neutral',
    CLOSED: 'neutral',
};

/** Orders read per page. */
export const SALES_ORDER_PAGE_SIZE = 50;
/** Records a picker offers for one search. */
export const PICKER_SIZE = 50;

// ─── Paths, relative to the tenant API ────────────────────────────────────

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : '';
}

/** The status a URL names, when it is one. */
export function salesOrderStatusOf(value: unknown): ErpSalesOrderStatusCode | undefined {
    return ERP_SALES_ORDER_STATUSES.find((s) => s === value);
}

export function salesOrderListPath(status: string | null | undefined, cursor?: string | null): string {
    return `/erp/sales-orders${query({ status: salesOrderStatusOf(status), limit: String(SALES_ORDER_PAGE_SIZE), cursor })}`;
}

export function salesOrderPath(orderId: string): string {
    return `/erp/sales-orders/${orderId}`;
}

export function customerPickerPath(term: string): string {
    return `/erp/customers${query({ status: 'ACTIVE', limit: String(PICKER_SIZE), q: term.trim() })}`;
}

export function itemPickerPath(term: string): string {
    return `/erp/inventory/items${query({ status: 'ACTIVE', limit: String(PICKER_SIZE), q: term.trim() })}`;
}

export const WAREHOUSE_LIST_PATH = '/erp/inventory/warehouses?limit=100';
export const OUTLET_LIST_PATH = '/erp/outlets?limit=100';

export function outletListPath(cursor?: string | null): string {
    return `${OUTLET_LIST_PATH}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
}

export function deliveriesPath(outletId: string, month: string): string {
    return `/erp/outlets/${outletId}/deliveries${query({ month })}`;
}

// ─── Figures ──────────────────────────────────────────────────────────────

/** An amount in minor units, in its own currency and the reader's locale. Zero is a figure, not a dash. */
export function salesMoneyText(minor: number, currency: string, locale: string): string {
    const text = minorAsText(minor);
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(text));
    } catch {
        return `${text} ${currency}`;
    }
}

/** Decimal text in the reader's own decimal mark: "1.5" is "1,5" in Bulgarian. No figure is rounded. */
export function decimalText(text: string, locale: string): string {
    return locale.startsWith('bg') ? text.replace('.', ',') : text;
}

/** What a person typed as a decimal, spelled as the API takes it: a comma is a decimal mark, spaces go. */
export function typedDecimal(text: string): string {
    return text.replace(/\s/g, '').replace(',', '.');
}

export function isPositive(quantity: string): boolean {
    const micro = tryQuantity(quantity);
    return micro !== null && micro > BigInt(0);
}

/** "20", "9" or "12,5" percent in basis points; null for what is not a rate. */
export function percentToBasisPoints(text: string): number | null {
    const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(typedDecimal(text));
    if (!match) return null;
    const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
    return bp <= 10_000 ? bp : null;
}

/** Basis points as percent: 2000 is "20", 950 is "9.5". */
export function basisPointsToPercent(bp: number): string {
    const whole = Math.floor(bp / 100);
    const rest = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
    return rest ? `${whole}.${rest}` : String(whole);
}

// ─── Writing an order ─────────────────────────────────────────────────────

/** A record a person chose in a picker: its id and what it was called there. */
export interface Picked { value: string; label: string }

export interface SalesOrderFormLine {
    /** Tells one card from another while lines are added and removed. */
    key: string;
    item: Picked | null;
    quantity: string;
    /** Null is the item's own unit. */
    unitId: string | null;
    /** Empty takes the item's list price. */
    unitPrice: string;
    /** In percent; empty takes the item's rate. */
    vatPercent: string;
}

export interface SalesOrderForm {
    customer: Picked | null;
    warehouseId: string | null;
    outletId: string | null;
    customerOrderRef: string;
    orderedDay: string;
    lines: readonly SalesOrderFormLine[];
}

export function blankSalesLine(key: string): SalesOrderFormLine {
    return { key, item: null, quantity: '', unitId: null, unitPrice: '', vatPercent: '' };
}

export type SalesFormMissing = 'customer' | 'warehouse' | 'orderedDay' | 'lines' | 'item' | 'quantity' | 'unitPrice' | 'vatPercent';

export interface SalesOrderContent {
    customerId: string;
    warehouseId: string;
    outletId: string | null;
    customerOrderRef: string | null;
    orderedDay: string;
    lines: Array<{ itemId: string; quantity: string; unitId?: string; unitPrice?: string; vatRateBp?: number }>;
}

/** What the order routes take, or the first thing missing and the line it is on. */
export function salesOrderContent(form: SalesOrderForm):
    | { ok: true; content: SalesOrderContent }
    | { ok: false; missing: SalesFormMissing; line: number } {
    const missing = (what: SalesFormMissing, line = 0) => ({ ok: false as const, missing: what, line });
    if (!form.customer) return missing('customer');
    if (!form.warehouseId) return missing('warehouse');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.orderedDay)) return missing('orderedDay');
    if (form.lines.length === 0) return missing('lines');
    const lines: SalesOrderContent['lines'] = [];
    for (const [index, l] of form.lines.entries()) {
        const line = index + 1;
        if (!l.item) return missing('item', line);
        const quantity = parseQuantity(typedDecimal(l.quantity));
        if (!quantity.ok) return missing('quantity', line);
        const unitPrice = typedDecimal(l.unitPrice);
        if (unitPrice !== '' && !parseQuantity(unitPrice, { allow: 'NOT_NEGATIVE' }).ok) return missing('unitPrice', line);
        const vatRateBp = l.vatPercent.trim() === '' ? undefined : percentToBasisPoints(l.vatPercent);
        if (vatRateBp === null) return missing('vatPercent', line);
        lines.push({
            itemId: l.item.value,
            quantity: quantity.text,
            ...(l.unitId ? { unitId: l.unitId } : {}),
            ...(unitPrice === '' ? {} : { unitPrice }),
            ...(vatRateBp === undefined ? {} : { vatRateBp }),
        });
    }
    const customerOrderRef = form.customerOrderRef.trim();
    return {
        ok: true,
        content: {
            customerId: form.customer.value, warehouseId: form.warehouseId, outletId: form.outletId,
            customerOrderRef: customerOrderRef || null, orderedDay: form.orderedDay, lines,
        },
    };
}

/** An order as the form opens on it: every line in the unit, at the price and rate it was agreed. */
export function salesFormOf({ order, desk }: Pick<SalesOrderDetail, 'order' | 'desk'>, locale: string): SalesOrderForm {
    const items = new Map(desk.items.map((i) => [i.id, i]));
    const units = new Map(desk.units.map((u) => [u.unitCode, u.id]));
    return {
        customer: { value: order.customerId, label: desk.customer?.legalName ?? '' },
        warehouseId: order.warehouseId,
        outletId: order.outletId,
        customerOrderRef: order.customerOrderRef ?? '',
        orderedDay: order.orderedDay,
        lines: order.lines.map((l) => ({
            key: l.id,
            item: { value: l.itemId, label: `${l.itemSku} · ${items.get(l.itemId)?.itemLabel ?? ''}` },
            quantity: decimalText(l.quantityText, locale),
            unitId: units.get(l.unitCode) ?? null,
            // Only somebody who sells changes an order, and they read its prices.
            unitPrice: l.unitPrice === null ? '' : decimalText(l.unitPrice, locale),
            vatPercent: decimalText(basisPointsToPercent(l.vatRateBp), locale),
        })),
    };
}

// ─── Moving stock ─────────────────────────────────────────────────────────

/** The day an act happened as the instant the API takes: midday in Sofia, or now for today. */
export function occurredAtOf(day: string, now: Date): string | undefined {
    if (day === '' || day === stockDayOf(now)) return undefined;
    // 12:00 at +02:00 is 12:00 or 13:00 in Sofia, the same day all year.
    return `${day}T12:00:00+02:00`;
}

/** Serial numbers typed or scanned one per line, or with commas between them. */
export function typedCodes(text: string): string[] {
    return text.split(/[\n,;]/).map((c) => c.trim()).filter((c) => c !== '');
}

export type AmountCheck = { ok: true; quantity: string } | { ok: false; why: 'INVALID' | 'TOO_MUCH' };

/** A quantity typed against the most there is. */
export function amountWithin(typed: string, most: string): AmountCheck {
    const parsed = parseQuantity(typedDecimal(typed));
    if (!parsed.ok) return { ok: false, why: 'INVALID' };
    const cap = tryQuantity(most);
    return cap !== null && parsed.micro > cap ? { ok: false, why: 'TOO_MUCH' } : { ok: true, quantity: parsed.text };
}

export interface ReturnPlace {
    key: string;
    lineId: string;
    lotCode: string | null;
    serialCode: string | null;
    /** The most this place may bring back, in the item's own unit. */
    most: string;
}

/**
 * Where goods may come back from, line by line and, for tracked goods, lot by
 * lot and serial number by serial number: what is still out, never more than
 * the line has to come back in this way. Which units were delivered and which
 * were not is the server's to refuse.
 */
export function returnPlaces(detail: Pick<SalesOrderDetail, 'order' | 'desk'>, act: 'CUSTOMER' | 'UNDELIVERED'): ReturnPlace[] {
    return detail.order.lines.flatMap((line) => {
        const returnable = salesLineReturnable(line);
        const cap = act === 'CUSTOMER' ? returnable.fromCustomer : returnable.undelivered;
        if (cap <= BigInt(0)) return [];
        const out = detail.desk.out.filter((o) => o.lineId === line.id && (o.lotCode !== null || o.serialCode !== null));
        if (out.length === 0) return [{ key: line.id, lineId: line.id, lotCode: null, serialCode: null, most: formatQuantity(cap) }];
        return out.map((o) => {
            const here = tryQuantity(o.quantity) ?? BigInt(0);
            return {
                key: `${line.id}:${o.lotCode ?? ''}:${o.serialCode ?? ''}`, lineId: line.id, lotCode: o.lotCode, serialCode: o.serialCode,
                most: formatQuantity(here < cap ? here : cap),
            };
        });
    });
}

/** Whether a dispatch still waits for somebody to say what became of it. */
export function awaitsOutcome(m: Pick<SalesOrderMovementRow, 'kind' | 'outcome' | 'reversedByMovementId'>): boolean {
    return m.kind === 'DISPATCH' && m.outcome === null && m.reversedByMovementId === null;
}

// ─── The month a delivery belongs to ──────────────────────────────────────

/** An outlet a month can be read for: an e-shop with a number, in the alternative regime at some time. */
export function hasRegime(outlet: Pick<OutletRow, 'shopId' | 'alternativeRegimeFrom'>): boolean {
    return outlet.shopId !== null && outlet.alternativeRegimeFrom !== null;
}

/** The months an outlet's regime covers up to this one, newest first, at most five years of them. */
export function regimeMonths(outlet: Pick<OutletRow, 'alternativeRegimeFrom' | 'alternativeRegimeTo'>, thisMonth: string): string[] {
    const from = outlet.alternativeRegimeFrom?.slice(0, 7);
    if (!from || !isPeriodText(thisMonth)) return [];
    const until = outlet.alternativeRegimeTo?.slice(0, 7);
    let at = until && until < thisMonth ? until : thisMonth;
    const months: string[] = [];
    while (at >= from && months.length < 60) {
        months.push(at);
        const [year, month] = at.split('-').map(Number);
        at = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
    }
    return months;
}

// ─── Outlets ──────────────────────────────────────────────────────────────

export interface OutletForm {
    outletRef: string;
    outletLabel: string;
    shopId: string;
    /** The first and last day of the alternative regime; empty is none. */
    from: string;
    to: string;
    status: 'ACTIVE' | 'ARCHIVED';
}

export function outletFormOf(outlet: OutletRow | null): OutletForm {
    return {
        outletRef: outlet?.outletRef ?? '', outletLabel: outlet?.outletLabel ?? '', shopId: outlet?.shopId ?? '',
        from: outlet?.alternativeRegimeFrom ?? '', to: outlet?.alternativeRegimeTo ?? '', status: outlet?.status ?? 'ACTIVE',
    };
}

export type OutletMissing = 'label' | 'ref' | 'shopId' | 'shopForRegime' | 'regimeOrder';

/** What an outlet still needs before the server is asked. */
export function outletMissing(form: OutletForm): OutletMissing | null {
    const shopId = form.shopId.trim();
    if (form.outletLabel.trim() === '') return 'label';
    if (!ERP_OUTLET_REF.test(form.outletRef.trim())) return 'ref';
    if (shopId !== '' && !ERP_SHOP_ID.test(shopId)) return 'shopId';
    if (form.from !== '' && shopId === '') return 'shopForRegime';
    if (form.to !== '' && (form.from === '' || form.to < form.from)) return 'regimeOrder';
    return null;
}

/** The request that saves the form: a new outlet whole, an edit's changes only, null when nothing changed. */
export function outletChange(outlet: OutletRow | null, form: OutletForm): Record<string, unknown> | null {
    const fields = {
        outletLabel: form.outletLabel.trim(), shopId: form.shopId.trim() || null,
        alternativeRegimeFrom: form.from || null, alternativeRegimeTo: form.to || null,
    };
    if (!outlet) return { outletRef: form.outletRef.trim(), ...fields };
    const changed = Object.entries({ ...fields, status: form.status }).filter(([key, value]) => value !== outlet[key as keyof OutletRow]);
    return changed.length === 0 ? null : { ...Object.fromEntries(changed), expectedVersion: outlet.version };
}
