/**
 * Transfers between warehouses, missing units and a warehouse's freeze
 * (Inflect Business P25.2b), as pure rules.
 *
 * A transfer line keeps two figures: what was sent, and what has left
 * transit. How it left (arrived, back at the source, written off) is read
 * from the resolved exceptions, so the breakdown always adds up to what the
 * journal says.
 *
 * @module lib/erp/stock-transfers
 */

export const ERP_STOCK_TRANSFER_STATUSES = ['IN_TRANSIT', 'PARTIALLY_RECEIVED', 'COMPLETED'] as const;
export type StockTransferStatus = (typeof ERP_STOCK_TRANSFER_STATUSES)[number];

export const ERP_STOCK_EXCEPTION_STATES = ['OPEN', 'RESOLVED'] as const;
export type StockExceptionState = (typeof ERP_STOCK_EXCEPTION_STATES)[number];

/** Where missing units turned out to be. */
export const ERP_STOCK_EXCEPTION_RESOLUTIONS = ['FOUND', 'RETURNED_TO_SOURCE', 'WRITTEN_OFF'] as const;
export type StockExceptionResolution = (typeof ERP_STOCK_EXCEPTION_RESOLUTIONS)[number];

/** Why a warehouse was frozen: closed codes, never a sentence. */
export const ERP_WAREHOUSE_FREEZE_CODES = ['STOCK_COUNT', 'DISCREPANCY', 'INCIDENT', 'RECALL', 'RECOVERY'] as const;
export type WarehouseFreezeCode = (typeof ERP_WAREHOUSE_FREEZE_CODES)[number];

export const stockTransferLabel = (transferNumber: number): string => `TR-${String(transferNumber).padStart(4, '0')}`;
export const stockExceptionLabel = (exceptionNumber: number): string => `EX-${String(exceptionNumber).padStart(4, '0')}`;

const ZERO = BigInt(0);

export interface TransferPart {
    itemId: string;
    lotId: string | null;
    serialId: string | null;
    quantity: { base: bigint };
}

/**
 * What left the bins, as transfer lines: one per item, lot or serial however
 * many bins it was taken from, in the order they were first named. `lineOf`
 * gives each part the index of its line.
 */
export function transferLinesOf<T extends TransferPart>(
    parts: readonly T[],
): { lines: { itemId: string; lotId: string | null; serialId: string | null; sent: bigint }[]; lineOf: number[] } {
    const lines: { itemId: string; lotId: string | null; serialId: string | null; sent: bigint }[] = [];
    const known = new Map<string, number>();
    const lineOf = parts.map((part) => {
        const key = `${part.itemId}:${part.lotId ?? '-'}:${part.serialId ?? '-'}`;
        const at = known.get(key) ?? lines.length;
        if (at === lines.length) {
            known.set(key, at);
            lines.push({ itemId: part.itemId, lotId: part.lotId, serialId: part.serialId, sent: ZERO });
        }
        lines[at].sent += part.quantity.base;
        return at;
    });
    return { lines, lineOf };
}

export interface TransferLineBreakdown {
    /** Put on hand at the destination, units found later included. */
    arrived: bigint;
    returned: bigint;
    writtenOff: bigint;
    /** Reported missing and not resolved: still in transit, and no receipt may take them. */
    missing: bigint;
    inTransit: bigint;
    /** What a receipt may still take. */
    receivable: bigint;
}

/** Where every unit of one transfer line is. */
export function transferLineBreakdown(
    line: { sent: bigint; received: bigint },
    exceptions: readonly { quantity: bigint; state: StockExceptionState; outcome: StockExceptionResolution | null }[],
): TransferLineBreakdown {
    const sum = (fits: (e: (typeof exceptions)[number]) => boolean): bigint =>
        exceptions.reduce((total, e) => (fits(e) ? total + e.quantity : total), ZERO);
    const returned = sum((e) => e.outcome === 'RETURNED_TO_SOURCE');
    const writtenOff = sum((e) => e.outcome === 'WRITTEN_OFF');
    const missing = sum((e) => e.state === 'OPEN');
    const inTransit = line.sent - line.received;
    return { arrived: line.received - returned - writtenOff, returned, writtenOff, missing, inTransit, receivable: inTransit - missing };
}

export type StockConservationState = 'CONSERVED' | 'DIFFERENT' | 'EMPTY';

/**
 * Whether what is in the warehouses and on the way is what the journal let in
 * and out. Transfers move stock between the two sides and are no part of it.
 * Nothing at all is `EMPTY`, never `CONSERVED`.
 */
export function stockConservationState(figures: { onHand: bigint; inTransit: bigint; journal: bigint; lines: number }): StockConservationState {
    if (figures.onHand + figures.inTransit !== figures.journal) return 'DIFFERENT';
    return figures.lines > 0 ? 'CONSERVED' : 'EMPTY';
}
