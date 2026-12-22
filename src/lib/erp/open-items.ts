/**
 * Open items kept (Inflect Business P16.3b), pure.
 *
 * An open item is one control line of a posted journal (P15): positive on a
 * debit, negative on a credit. What is still open is its amount less the live
 * allocations that match it; what is owed is that amount from the book's
 * side: a customer owes the debit balance, the book owes a supplier the
 * credit balance. A disputed amount is shown apart and never ages.
 *
 * Nothing here reads a database or a clock: every day is passed in.
 *
 * @module lib/erp/open-items
 */

/** Aging columns, in order. Unapplied credit (owed < 0) is its own column. */
export const ERP_AGING_BUCKETS = ['NOT_DUE', 'DAYS_1_30', 'DAYS_31_60', 'DAYS_61_90', 'OVER_90', 'UNAPPLIED_CREDIT'] as const;
export type ErpAgingBucket = (typeof ERP_AGING_BUCKETS)[number];

export const ERP_DISPUTE_CODES = ['PRICE', 'QUANTITY', 'NOT_DELIVERED', 'QUALITY', 'DUPLICATE', 'OTHER'] as const;
export type ErpDisputeCode = (typeof ERP_DISPUTE_CODES)[number];

export const ERP_DISPUTE_RESOLUTIONS = ['UPHELD', 'WITHDRAWN', 'CREDITED'] as const;
export type ErpDisputeResolution = (typeof ERP_DISPUTE_RESOLUTIONS)[number];

/** `SOURCE_REVERSED` is kept for the source whose reversal reopens it (P20). */
export const ERP_ALLOCATION_REVERSAL_CODES = ['ENTERED_IN_ERROR', 'WRONG_ITEM', 'WRONG_AMOUNT', 'SOURCE_REVERSED'] as const;
export type ErpAllocationReversalCode = (typeof ERP_ALLOCATION_REVERSAL_CODES)[number];

export const ERP_REMINDER_STAGES = ['DUE_SOON', 'OVERDUE', 'OVERDUE_30'] as const;
export type ErpReminderStage = (typeof ERP_REMINDER_STAGES)[number];

/** A reminder that payment is due goes this many days before the due day. */
export const ERP_DUE_SOON_DAYS = 3;

export type ErpCounterparty = 'CUSTOMER' | 'SUPPLIER';

const DAY_MS = 86_400_000;

/** Whole days from `fromDay` to `toDay` (both `YYYY-MM-DD`, UTC). */
export function daysBetween(fromDay: string, toDay: string): number {
    return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS);
}

/** What is still open on an item: its signed amount less live allocations. */
export function openSignedMinor(signedMinor: number, allocatedMinor: number): number {
    // The database never allocates beyond an item; a reading outside that is
    // held to the item's own bounds rather than shown as more than it was.
    const used = Math.min(Math.max(allocatedMinor, 0), Math.abs(signedMinor));
    return signedMinor > 0 ? signedMinor - used : signedMinor + used;
}

/** An open signed amount as owed from the book's side of the counterparty. */
export function owedMinor(counterparty: ErpCounterparty, openSigned: number): number {
    return counterparty === 'CUSTOMER' ? openSigned : -openSigned;
}

/**
 * The aging column of an owed amount: unapplied credit when negative, else by
 * days past the due day (or the entry day when the item names no due day).
 */
export function agingBucket(owed: number, dueOrEntryDay: string, asOfDay: string): ErpAgingBucket {
    if (owed < 0) return 'UNAPPLIED_CREDIT';
    const late = daysBetween(dueOrEntryDay, asOfDay);
    if (late <= 0) return 'NOT_DUE';
    if (late <= 30) return 'DAYS_1_30';
    if (late <= 60) return 'DAYS_31_60';
    if (late <= 90) return 'DAYS_61_90';
    return 'OVER_90';
}

/** The disputed part of what is owed: never more than is owed, never negative. */
export function disputedPart(owed: number, disputedMinor: number): number {
    if (owed <= 0 || disputedMinor <= 0) return 0;
    return Math.min(owed, disputedMinor);
}

/** The reminder stage an item is in on a day, or null when none is due. */
export function reminderStageFor(dueDay: string, asOfDay: string): ErpReminderStage | null {
    const late = daysBetween(dueDay, asOfDay);
    if (late >= 30) return 'OVERDUE_30';
    if (late >= 1) return 'OVERDUE';
    if (late >= -ERP_DUE_SOON_DAYS) return 'DUE_SOON';
    return null;
}

export interface AgingItem {
    counterpartyId: string;
    currency: string;
    owedMinor: number;
    disputedMinor: number;
    bucketDay: string;
}

export interface AgingRow {
    counterpartyId: string;
    currency: string;
    buckets: Record<ErpAgingBucket, number>;
    disputedMinor: number;
    totalMinor: number;
}

function emptyBuckets(): Record<ErpAgingBucket, number> {
    return { NOT_DUE: 0, DAYS_1_30: 0, DAYS_31_60: 0, DAYS_61_90: 0, OVER_90: 0, UNAPPLIED_CREDIT: 0 };
}

/**
 * Aging per counterparty and currency, never converted. A disputed amount is
 * taken out of its bucket and shown in `disputedMinor`; the total is
 * everything owed, disputed included, so the buckets and the disputed column
 * add up to it.
 */
export function agingRows(items: readonly AgingItem[], asOfDay: string): AgingRow[] {
    const rows = new Map<string, AgingRow>();
    for (const item of items) {
        if (item.owedMinor === 0) continue;
        const key = `${item.counterpartyId}\u0000${item.currency}`;
        let row = rows.get(key);
        if (!row) {
            row = { counterpartyId: item.counterpartyId, currency: item.currency, buckets: emptyBuckets(), disputedMinor: 0, totalMinor: 0 };
            rows.set(key, row);
        }
        const disputed = disputedPart(item.owedMinor, item.disputedMinor);
        row.buckets[agingBucket(item.owedMinor, item.bucketDay, asOfDay)] += item.owedMinor - disputed;
        row.disputedMinor += disputed;
        row.totalMinor += item.owedMinor;
    }
    return [...rows.values()].sort((a, b) =>
        a.counterpartyId < b.counterpartyId ? -1 : a.counterpartyId > b.counterpartyId ? 1 : a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0);
}

export const ERP_REMINDER_WITHDRAWAL_REASONS = ['SETTLED', 'DISPUTED', 'AMOUNT_CHANGED'] as const;
export type ErpReminderWithdrawalReason = (typeof ERP_REMINDER_WITHDRAWAL_REASONS)[number];

/**
 * Why a queued reminder must not be delivered, read when it is delivered:
 * its item is settled (or gone), now disputed, or owes another amount than
 * the reminder states. `null` delivers it as queued.
 */
export function reminderWithdrawalReason(
    queuedMinor: number,
    item: { owedMinor: number; disputed: boolean } | null,
): ErpReminderWithdrawalReason | null {
    if (!item || item.owedMinor <= 0) return 'SETTLED';
    if (item.disputed) return 'DISPUTED';
    if (item.owedMinor !== queuedMinor) return 'AMOUNT_CHANGED';
    return null;
}
