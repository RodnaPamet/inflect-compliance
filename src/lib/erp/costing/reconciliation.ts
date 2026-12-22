/**
 * How a month's stock value is held against the ledger and the stock journal
 * (Inflect Business P26.2). Pure and client-safe.
 *
 * Goods may move in one month and be valued on the first day of the next open
 * one. That is explained, by quantity and amount, and is no difference. What
 * waits for a value or was not read yet is named as such. Only what is left
 * after those is a difference nobody can explain.
 *
 * @module lib/erp/costing/reconciliation
 */
import type { ErpCostHoldCode, ErpValueEffect } from './contract';

/** What a person does about something that waits, as the close names it. */
export const STOCK_WAIT_CODES = ['STOCK_COST_MISSING', 'STOCK_POLICY_MISSING', 'STOCK_VALUE_TOO_LARGE', 'STOCK_BEHIND'] as const;
export type StockWaitCode = (typeof STOCK_WAIT_CODES)[number];

/** State its cost, approve a policy, split it, or first value what it waits behind. */
export const STOCK_WAIT_OF: Readonly<Record<ErpCostHoldCode, StockWaitCode>> = {
    OPENING_COST: 'STOCK_COST_MISSING', COST_UNKNOWN: 'STOCK_COST_MISSING', OTHER_CURRENCY: 'STOCK_COST_MISSING', NO_POLICY: 'STOCK_POLICY_MISSING', VALUE_TOO_LARGE: 'STOCK_VALUE_TOO_LARGE',
    SALE_NOT_COSTED: 'STOCK_BEHIND', TRANSFER_NOT_COSTED: 'STOCK_BEHIND', BEHIND: 'STOCK_BEHIND', NO_OPEN_MONTH: 'STOCK_BEHIND',
};

export type StockBucket = 'in' | 'out' | 'adjustments';

/** Goods that came, goods that left, and everything that corrects one of them or changes a value alone. */
const BUCKETS: Readonly<Record<ErpValueEffect, StockBucket>> = {
    OPENING: 'in', RECEIPT: 'in', CUSTOMER_RETURN: 'in', TRANSFER_IN: 'in',
    ISSUE: 'out', SUPPLIER_RETURN: 'out', TRANSFER_OUT: 'out',
    COUNT_GAIN: 'adjustments', COUNT_LOSS: 'adjustments', UNDO: 'adjustments', BILL_CLEARING: 'adjustments', BILL_VARIANCE: 'adjustments', BILL_UNDONE: 'adjustments',
    LANDED_COST: 'adjustments', WRITE_DOWN: 'adjustments', WRITE_UP: 'adjustments', SETTLEMENT: 'adjustments', METHOD_CHANGE: 'adjustments',
};
export const stockBucketOf = (effect: ErpValueEffect): StockBucket => BUCKETS[effect];

/** One item in one warehouse at a day's end, in millionths of its base unit. */
export interface StockPosition {
    /** On hand by the stock journal. */
    readonly journal: bigint;
    /** By the value entries booked up to the day. */
    readonly valued: bigint;
    /** Moved by the day, valued on a later one. */
    readonly late: bigint;
    /** Moved by the day, waiting for a value. */
    readonly waiting: bigint;
    /** Moved by the day, not read by a costing run yet. */
    readonly unread: bigint;
}

/** What none of the known causes explains; zero in books that are whole. */
export function unexplainedQuantity(p: StockPosition): bigint {
    return p.journal - p.valued - p.late - p.waiting - p.unread;
}

/**
 * The day the oldest goods still not billed came in. Bills and goods sent
 * back are taken from the oldest receipts first. `null`: nothing is left.
 */
export function openSince(receipts: ReadonlyArray<{ readonly day: string; readonly quantity: bigint }>, settled: bigint): string | null {
    let left = settled;
    for (const r of [...receipts].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
        left -= r.quantity;
        if (left < BigInt(0)) return r.day;
    }
    return null;
}

/** Whole days from one day to a later one. */
export function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
