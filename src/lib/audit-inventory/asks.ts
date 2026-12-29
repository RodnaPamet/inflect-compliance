/**
 * What to ask the client for when the data is not enough (Infleqt Audit 7a). A
 * link to a new evidence request names one of these, and the form is filled in
 * the reader's language; the auditor changes it before it is sent.
 *
 * Pure.
 */
import type { InventoryProcedure, NotEnough } from '@/lib/audit-datasets/column-uses';

export const INVENTORY_ASKS = ['STOCK_LIST', 'STOCK_LIST_AGAIN', 'STOCK_VALUES', 'PRICES', 'MOVEMENTS', 'DOCUMENT_NUMBERS'] as const;
export type InventoryAsk = (typeof INVENTORY_ASKS)[number];

export const isInventoryAsk = (ask: unknown): ask is InventoryAsk => (INVENTORY_ASKS as readonly unknown[]).includes(ask);

/** Null: nothing the client could send would change it. Rows that were removed come back from a file that may still be here. */
export function askFor(why: NotEnough, procedure: InventoryProcedure): InventoryAsk | null {
    switch (why) {
        case 'NO_STOCK_LIST':
            return 'STOCK_LIST';
        case 'STOCK_VALUE_MISSING':
            return 'STOCK_VALUES';
        case 'NO_PRICE_TO_COMPARE':
            return 'PRICES';
        case 'NO_MOVEMENTS':
        case 'NO_MOVEMENT_DATES':
        case 'PERIOD_NOT_COVERED':
        case 'MOVEMENTS_UNDER_A_YEAR':
            return procedure === 'VALUATION' ? null : 'MOVEMENTS';
        case 'DOCUMENT_NUMBER_MISSING':
            return 'DOCUMENT_NUMBERS';
        default:
            return null;
    }
}
