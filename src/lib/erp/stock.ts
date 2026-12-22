/**
 * Pure rules of the ERP stock journal (Inflect Business P25.2a). No database,
 * no clock: every caller passes its times.
 *
 * A quantity here is a BigInt of MILLIONTHS of the item's base unit, as
 * `quantity.ts` parses it. The journal is the record: a balance is the sum of
 * its lines, kept by the line trigger, and nothing else writes one.
 *
 * @module lib/erp/stock
 */

export const ERP_STOCK_MOVEMENT_KINDS = [
    'OPENING',
    'RECEIPT',
    'RESERVATION',
    'RELEASE',
    'DISPATCH',
    'CUSTOMER_RETURN',
    'UNDELIVERED_RETURN',
    'SUPPLIER_RETURN',
    'TRANSFER_OUT',
    'TRANSFER_IN',
    'RELOCATION',
    'CORRECTION',
] as const;
export type StockMovementKind = (typeof ERP_STOCK_MOVEMENT_KINDS)[number];

export const ERP_STOCK_SOURCE_KINDS = [
    'ACTIVATION',
    'PURCHASE_ORDER',
    'SALES_ORDER',
    'TRANSFER',
    'CORRECTION',
    'DIRECT',
] as const;
export type StockSourceKind = (typeof ERP_STOCK_SOURCE_KINDS)[number];

/** Why stock is corrected by hand. A REVERSAL is asked for by naming its movement. */
export const ERP_STOCK_CORRECTION_REASONS = [
    'COUNT_DIFFERENCE',
    'DAMAGE',
    'EXPIRED',
    'FOUND',
    'ENTRY_ERROR',
] as const;
export type StockCorrectionReason = (typeof ERP_STOCK_CORRECTION_REASONS)[number];

/** Which sources may ask for a kind. The CHECK `ErpStockMovement_shape` holds the same. */
export const ERP_STOCK_KIND_SOURCES: Readonly<Record<StockMovementKind, readonly StockSourceKind[]>> = {
    OPENING: ['ACTIVATION'],
    RECEIPT: ['PURCHASE_ORDER', 'DIRECT'],
    RESERVATION: ['SALES_ORDER', 'DIRECT', 'ACTIVATION'],
    RELEASE: ['SALES_ORDER', 'DIRECT'],
    DISPATCH: ['SALES_ORDER', 'DIRECT'],
    CUSTOMER_RETURN: ['SALES_ORDER'],
    UNDELIVERED_RETURN: ['SALES_ORDER'],
    SUPPLIER_RETURN: ['PURCHASE_ORDER', 'DIRECT'],
    TRANSFER_OUT: ['TRANSFER'],
    TRANSFER_IN: ['TRANSFER'],
    RELOCATION: ['DIRECT'],
    CORRECTION: ['CORRECTION', 'ACTIVATION'],
};

const ZERO = BigInt(0);

/**
 * Whether a line's deltas are the ones its kind may carry. The CHECK
 * `ErpStockMovementLine_shape` holds the same.
 */
export function stockLineSignsFit(kind: StockMovementKind, onHandDelta: bigint, reservedDelta: bigint): boolean {
    switch (kind) {
        case 'RESERVATION':
            return onHandDelta === ZERO && reservedDelta > ZERO;
        case 'RELEASE':
            return onHandDelta === ZERO && reservedDelta < ZERO;
        case 'OPENING':
        case 'RECEIPT':
        case 'CUSTOMER_RETURN':
        case 'UNDELIVERED_RETURN':
        case 'TRANSFER_IN':
            return onHandDelta > ZERO && reservedDelta === ZERO;
        case 'DISPATCH':
        case 'SUPPLIER_RETURN':
        case 'TRANSFER_OUT':
            return onHandDelta < ZERO && reservedDelta <= ZERO && reservedDelta >= onHandDelta;
        case 'RELOCATION':
        case 'CORRECTION':
            return onHandDelta !== ZERO && reservedDelta === ZERO;
    }
}

export interface StockPlace {
    readonly warehouseId: string;
    readonly binId: string;
    readonly itemId: string;
    readonly lotId: string | null;
    readonly serialId: string | null;
}

/** The one key of a balance; the CHECK `ErpStockBalance_shape` spells the same. */
export function balanceKeyOf(place: StockPlace): string {
    return [place.warehouseId, place.binId, place.itemId, place.lotId ?? '-', place.serialId ?? '-'].join(':');
}

/** The day a moment falls on where the stock is kept (Europe/Sofia). */
export function stockDayOf(at: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Sofia',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(at);
}

/** A lot is good through its expiry day and expired after it. */
export function isLotExpired(expiryDay: string | null, day: string): boolean {
    return expiryDay !== null && expiryDay < day;
}

export interface StockBalanceFigures {
    readonly onHand: bigint;
    readonly reserved: bigint;
    readonly binUse: 'STORAGE' | 'QUARANTINE';
    readonly expiryDay: string | null;
}

/** What of one balance may be reserved or dispatched on a day. */
export function availableOf(balance: StockBalanceFigures, day: string): bigint {
    if (balance.binUse !== 'STORAGE' || isLotExpired(balance.expiryDay, day)) return ZERO;
    return balance.onHand - balance.reserved;
}

export interface StockAvailability {
    readonly onHand: bigint;
    readonly reserved: bigint;
    readonly quarantined: bigint;
    readonly expired: bigint;
    readonly available: bigint;
}

/** The figures of several balances: quarantined and expired stock is on hand, never available. */
export function sumAvailability(balances: readonly StockBalanceFigures[], day: string): StockAvailability {
    let onHand = ZERO;
    let reserved = ZERO;
    let quarantined = ZERO;
    let expired = ZERO;
    let available = ZERO;
    for (const b of balances) {
        onHand += b.onHand;
        reserved += b.reserved;
        if (b.binUse !== 'STORAGE') quarantined += b.onHand;
        else if (isLotExpired(b.expiryDay, day)) expired += b.onHand;
        available += availableOf(b, day);
    }
    return { onHand, reserved, quarantined, expired, available };
}

export interface FefoCandidate extends StockBalanceFigures {
    readonly balanceKey: string;
    readonly binCode: string;
    readonly lotCode: string | null;
    readonly serialCode: string | null;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** First expired first out: the soonest expiry, none last, then lot, bin and serial by code. */
export function compareFefo(a: FefoCandidate, b: FefoCandidate): number {
    if (a.expiryDay !== b.expiryDay) {
        if (a.expiryDay === null) return 1;
        if (b.expiryDay === null) return -1;
        return byText(a.expiryDay, b.expiryDay);
    }
    return (
        byText(a.lotCode ?? '', b.lotCode ?? '') ||
        byText(a.binCode, b.binCode) ||
        byText(a.serialCode ?? '', b.serialCode ?? '') ||
        byText(a.balanceKey, b.balanceKey)
    );
}

export interface FefoAllocation<T extends FefoCandidate> {
    readonly taken: readonly { readonly candidate: T; readonly quantity: bigint }[];
    /** What could not be found; zero when the whole quantity was allocated. */
    readonly missing: bigint;
}

/** Takes a quantity from what is available on a day, soonest expiry first. */
export function allocateFefo<T extends FefoCandidate>(
    candidates: readonly T[],
    needed: bigint,
    day: string,
): FefoAllocation<T> {
    const taken: { candidate: T; quantity: bigint }[] = [];
    let missing = needed;
    for (const candidate of [...candidates].sort(compareFefo)) {
        if (missing <= ZERO) break;
        const free = availableOf(candidate, day);
        if (free <= ZERO) continue;
        const quantity = free < missing ? free : missing;
        taken.push({ candidate, quantity });
        missing -= quantity;
    }
    return { taken, missing };
}

/**
 * Lines in the order they are applied: what leaves before what arrives, so a
 * unit carried between two bins is never on hand in both.
 */
export function outgoingFirst<T extends { readonly onHandDelta: bigint }>(lines: readonly T[]): T[] {
    return [...lines.filter((l) => l.onHandDelta < ZERO), ...lines.filter((l) => l.onHandDelta >= ZERO)];
}

/** The kinds one correction may undo. The trigger `erp_stock_movement_guard` holds the same. */
export const ERP_STOCK_REVERSIBLE_KINDS: readonly StockMovementKind[] = [
    'RECEIPT',
    'DISPATCH',
    'CUSTOMER_RETURN',
    'UNDELIVERED_RETURN',
    'SUPPLIER_RETURN',
    'RELOCATION',
    'CORRECTION',
];

/**
 * The sources whose movements a correction may undo. A step whose document
 * counts what moved adds its own here once that count follows an undoing.
 */
export const ERP_STOCK_REVERSIBLE_SOURCES: readonly StockSourceKind[] = ['DIRECT', 'CORRECTION', 'PURCHASE_ORDER', 'SALES_ORDER'];

/** The on-hand inverse of a movement's lines, each naming the line it undoes. */
export function inverseOf<T extends { readonly id: string; readonly onHandDelta: bigint }>(
    lines: readonly T[],
): { readonly line: T; readonly onHandDelta: bigint; readonly reversesLineId: string }[] {
    return outgoingFirst(lines.map((line) => ({ line, onHandDelta: -line.onHandDelta, reversesLineId: line.id })));
}

/**
 * A lot or serial code as it is kept: NFC, no surrounding space, upper case,
 * 1 to 64 letters, digits and `. _ - / + # : ( )`. `null` when it is not one.
 */
export function stockCodeOf(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const code = value.normalize('NFC').trim().toUpperCase();
    return /^[\p{L}\p{N}._\-/+#:()]{1,64}$/u.test(code) ? code : null;
}

/**
 * The advisory keys a movement takes before it reads anything: one per item.
 * The caller locks them in one statement ordered by their hash, so two
 * movements naming the same items in another order never cross.
 */
export function stockLockKeys(tenantId: string, itemIds: readonly string[]): string[] {
    return [...new Set(itemIds)].sort().map((itemId) => `erp-stock:${tenantId}:${itemId}`);
}
