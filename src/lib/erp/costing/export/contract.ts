/**
 * The Audit evidence export of stock, version 1 (Inflect Business P26.3): five
 * CSV files and a manifest that names each one's rows, controls and hash.
 *
 * Written down for readers outside ERP in
 * `docs/inflect-business/audit-evidence-format.md`. A change to a column, a
 * control or a code here is a new schema version there, never a silent one.
 * This is not the tax authority's stock file and shares no code with one.
 *
 * @module lib/erp/costing/export/contract
 */
import type { ErpValueEffect } from '../contract';

export const STOCK_EXPORT_SCHEMA = 'inflect-business.audit-evidence/1';

export const STOCK_EXPORT_KINDS = ['stock', 'movements', 'sales', 'purchase-costs', 'prices'] as const;
export type StockExportKind = (typeof STOCK_EXPORT_KINDS)[number];

export const isStockExportKind = (value: unknown): value is StockExportKind => (STOCK_EXPORT_KINDS as readonly unknown[]).includes(value);
export const stockExportFileName = (kind: StockExportKind): string => `${kind}.csv`;

/**
 * What a cell holds. Only `text` was typed by a person, so only `text` is
 * kept from being read as a formula: a minus sign on a number is a number's.
 */
export type StockCellType = 'text' | 'quantity' | 'money' | 'price' | 'day' | 'moment' | 'count' | 'flag' | 'kind' | 'basis';
export interface StockColumn {
    readonly name: string;
    readonly type: StockCellType;
    /** The cell may be empty. */
    readonly optional?: true;
}

const col = (name: string, type: StockCellType, optional?: true): StockColumn => (optional ? { name, type, optional } : { name, type });
const ITEM = [col('warehouse', 'text'), col('sku', 'text'), col('unit', 'text'), col('currency', 'text')] as const;

export const STOCK_EXPORT_COLUMNS: Readonly<Record<StockExportKind, readonly StockColumn[]>> = {
    stock: [
        ...ITEM, col('snapshot_date', 'day'), col('description_bg', 'text', true), col('lot', 'text', true), col('opening_qty', 'quantity'), col('closing_qty', 'quantity'),
        col('unit_cost', 'price', true), col('closing_value', 'money'), col('opening_value', 'money'),
    ],
    movements: [
        ...ITEM, col('movement_id', 'text'), col('effective_at', 'moment'), col('posted_at', 'moment'), col('kind', 'kind'), col('signed_qty', 'quantity'),
        col('source_line', 'text', true), col('reversal_of', 'text', true), col('journal_id', 'text', true), col('value_change', 'money'), col('booked_on', 'day'),
        col('late', 'flag'), col('value_entry', 'count'),
    ],
    sales: [
        ...ITEM, col('document_line', 'text', true), col('recognition_date', 'day'), col('signed_qty', 'quantity'), col('net_amount', 'money'), col('cost_of_sales', 'money'),
        col('movement_id', 'text'), col('allocated_qty', 'quantity'), col('journal_id', 'text', true), col('value_entry', 'count'),
    ],
    'purchase-costs': [
        ...ITEM, col('receipt_line', 'text'), col('effective_date', 'day'), col('supplier_ref', 'text', true), col('quantity', 'quantity'), col('unit_cost', 'price', true),
        col('basis', 'basis'), col('total_cost', 'money'), col('value_entry', 'count'),
    ],
    prices: [...ITEM, col('price_list', 'text'), col('start_inclusive', 'day'), col('end_exclusive', 'day'), col('net_unit_price', 'price')],
};

/** The columns that name one row of a file, and stay the same from one revision to the next. */
export const STOCK_EXPORT_ROW_KEY: Readonly<Record<StockExportKind, readonly string[]>> = {
    stock: ['warehouse', 'sku'], movements: ['value_entry'], sales: ['value_entry'], 'purchase-costs': ['value_entry'], prices: ['warehouse', 'price_list'],
};

export const columnAt = (kind: StockExportKind, name: string): number => STOCK_EXPORT_COLUMNS[kind].findIndex((c) => c.name === name);

/** What a movement row calls each effect on a stock's value. */
export const STOCK_MOVEMENT_KINDS: Readonly<Record<ErpValueEffect, string>> = {
    OPENING: 'opening', RECEIPT: 'receipt', ISSUE: 'dispatch', CUSTOMER_RETURN: 'customer_return', SUPPLIER_RETURN: 'supplier_return',
    TRANSFER_OUT: 'transfer_out', TRANSFER_IN: 'transfer_in', COUNT_GAIN: 'count_gain', COUNT_LOSS: 'count_loss', UNDO: 'undo',
    BILL_CLEARING: 'bill_clearing', BILL_VARIANCE: 'bill_variance', BILL_UNDONE: 'bill_undone', LANDED_COST: 'landed_cost',
    WRITE_DOWN: 'write_down', WRITE_UP: 'write_up', SETTLEMENT: 'settlement', METHOD_CHANGE: 'method_change',
};
/** Throws on an effect this version has no name for: a new one is a new version. */
export function movementKindOf(effect: string): string {
    if (!Object.hasOwn(STOCK_MOVEMENT_KINDS, effect)) throw new Error(`The value effect ${effect} has no name in the export.`);
    return STOCK_MOVEMENT_KINDS[effect as ErpValueEffect];
}

/**
 * Why a row is in the purchase costs. What the stock cost before the period,
 * the stated opening included, is history and never counted as a receipt of it.
 */
export const PURCHASE_COST_BASES = ['opening_history', 'period_receipt', 'period_return', 'period_cost_change'] as const;
export type PurchaseCostBasis = (typeof PURCHASE_COST_BASES)[number];

export function purchaseCostBasis(effect: string, undoneEffect: string | null, beforePeriod: boolean): PurchaseCostBasis {
    const of = effect === 'UNDO' ? undoneEffect : effect;
    if (beforePeriod || of === 'OPENING') return 'opening_history';
    if (of === 'RECEIPT') return 'period_receipt';
    return of === 'SUPPLIER_RETURN' ? 'period_return' : 'period_cost_change';
}

const ZERO = BigInt(0);
const TWO = BigInt(2);

/** Half away from zero, the rounding the manifest names. */
export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
    if (denominator <= ZERO) throw new RangeError('A rounding needs a positive denominator.');
    const size = numerator < ZERO ? -numerator : numerator;
    const rounded = (size * TWO + denominator) / (denominator * TWO);
    return numerator < ZERO ? -rounded : rounded;
}

/**
 * The part of an order line's net that one delivery of it carries: the net of
 * all delivered with it, less the net of all delivered before. The parts of a
 * line delivered in full add up to its net to the cent, however it was split.
 */
export function allocatedNet(lineNetMinor: bigint, lineQuantity: bigint, deliveredAfter: bigint, quantity: bigint): bigint {
    const upTo = (q: bigint) => roundHalfUp(lineNetMinor * q, lineQuantity);
    return upTo(deliveredAfter) - upTo(deliveredAfter - quantity);
}

/** A decimal in millionths as a price: at least two decimals, at most six. */
export function priceText(millionths: bigint): string {
    const size = millionths < ZERO ? -millionths : millionths;
    const digits = size.toString().padStart(7, '0');
    const decimals = digits.slice(-6).replace(/0{1,4}$/, '');
    return `${millionths < ZERO ? '-' : ''}${digits.slice(0, -6)}.${decimals}`;
}

/** What one unit is worth: worked out for the reader, never the exact figure. Empty where there are no units. */
export function unitCostText(valueMinor: bigint, quantityMicro: bigint): string {
    if (quantityMicro === ZERO) return '';
    const size = quantityMicro < ZERO ? -quantityMicro : quantityMicro;
    // Cents are ten thousand millionths; the quantity is in millionths.
    return priceText(roundHalfUp((quantityMicro < ZERO ? -valueMinor : valueMinor) * BigInt(10_000) * BigInt(1_000_000), size));
}

/** A stored price text with the two decimals a reader expects. */
export function paddedPrice(text: string): string {
    const [whole, decimals = ''] = text.split('.');
    return `${whole}.${decimals.padEnd(2, '0')}`;
}

/** A local moment with its distance from UTC, as in 2026-11-11T09:00:00+02:00. */
export function momentText(local: string, offsetMinutes: number): string {
    const size = Math.abs(offsetMinutes);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${local}${offsetMinutes < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}

/** The day after a calendar day. */
export function dayAfter(day: string): string {
    const at = new Date(`${day}T00:00:00.000Z`);
    at.setUTCDate(at.getUTCDate() + 1);
    return at.toISOString().slice(0, 10);
}
