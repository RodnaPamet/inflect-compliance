/**
 * What an order line's availability reads as (Inflect Business P10.2). Pure,
 * no I/O, so the rules are unit-tested and the screens show exactly what the
 * server decided.
 *
 * Availability is the provider's, read when asked and never kept: on hand
 * less what the provider's own reservations hold, summed over warehouses and
 * lots in the provider's unit, with the time each figure is from. A read is
 *   - FRESH while every figure is younger than `CRM_STOCK_FRESH_MS` (and not
 *     from the future beyond a small skew), the provider stands behind each
 *     (`notPromised` is not set) and they are all there is;
 *   - STALE otherwise: the figures are shown with their time, and promise
 *     nothing (`sufficient` is null);
 *   - UNAVAILABLE when the provider did not answer, or answered that another
 *     system keeps the item and it holds no figure: no figure at all, which is
 *     not zero;
 *   - NOT_LINKED when the line's product is not linked to an item;
 *   - UNIT_MISMATCH when the line's unit is not the one the link was made in,
 *     or the provider counts the item in another unit now.
 * Zero is a FRESH answer with nothing available. Only a FRESH read says
 * whether enough is available for the line; CRM reserves nothing, so even a
 * FRESH "enough" is the provider's figure at its time, not a promise.
 */
import type { StockFailure, StockItemAvailability, StockResult } from './contract';
import { formatStockQuantity, parseStockQuantity } from './quantity';

/** How long a provider's figure is fresh. */
export const CRM_STOCK_FRESH_MS = 15 * 60_000;
/** A figure stamped this far ahead of CRM's clock is still read as now; further is stale. */
export const CRM_STOCK_FUTURE_SKEW_MS = 5 * 60_000;

export const CRM_STOCK_LINE_STATES = ['FRESH', 'STALE', 'UNAVAILABLE', 'NOT_LINKED', 'UNIT_MISMATCH'] as const;
export type CrmStockLineState = (typeof CRM_STOCK_LINE_STATES)[number];

export interface CrmStockWarehouseFigure {
    warehouseCode: string;
    lotCode: string | null;
    onHand: string;
    reserved: string;
    available: string;
    sourceTime: Date;
}

export interface CrmStockLineAvailability {
    position: number;
    state: CrmStockLineState;
    externalItemId: string | null;
    unitCode: string | null;
    /** Decimal text, summed; null when there is no figure (UNAVAILABLE, NOT_LINKED, UNIT_MISMATCH). */
    onHand: string | null;
    reserved: string | null;
    /** On hand less reserved; may be below zero when the provider holds more reserved than on hand. */
    available: string | null;
    /** Whether enough is available for the line: only on a FRESH read, null otherwise. */
    sufficient: boolean | null;
    /** The oldest figure's time, or the provider's answer time when it holds none. */
    sourceTime: Date | null;
    failure: StockFailure | null;
    warehouses: CrmStockWarehouseFigure[];
}

export interface AvailabilityLine {
    position: number;
    unitLabel: string;
    /** Decimal text, the ordered quantity. */
    quantity: string;
}

export interface AvailabilityLink {
    externalItemId: string;
    providerUnitCode: string;
    unitLabel: string;
}

function empty(position: number, state: CrmStockLineState, link: AvailabilityLink | null, failure: StockFailure | null = null): CrmStockLineAvailability {
    return {
        position,
        state,
        externalItemId: link?.externalItemId ?? null,
        unitCode: link?.providerUnitCode ?? null,
        onHand: null,
        reserved: null,
        available: null,
        sufficient: null,
        sourceTime: null,
        failure,
        warehouses: [],
    };
}

/** Whether a figure from `sourceTime` is fresh at `now`. */
export function isFreshStockFigure(sourceTime: Date, now: Date): boolean {
    const age = now.getTime() - sourceTime.getTime();
    return age <= CRM_STOCK_FRESH_MS && age >= -CRM_STOCK_FUTURE_SKEW_MS;
}

/**
 * One line's availability. `answer` is the provider's answer for the linked
 * item (null when the line has no link, so nothing was asked).
 */
export function lineAvailability(
    line: AvailabilityLine,
    link: AvailabilityLink | null,
    answer: StockResult<StockItemAvailability> | null,
    now: Date,
): CrmStockLineAvailability {
    if (!link) return empty(line.position, 'NOT_LINKED', null);
    if (link.unitLabel !== line.unitLabel) return empty(line.position, 'UNIT_MISMATCH', link);
    if (!answer || !answer.ok) return empty(line.position, 'UNAVAILABLE', link, answer && !answer.ok ? answer.failure : 'UNEXPECTED_SHAPE');
    const balances = answer.value.balances;
    if (balances.some((b) => b.unitCode !== link.providerUnitCode)) return empty(line.position, 'UNIT_MISMATCH', link);

    if (answer.value.incomplete && balances.length === 0) return empty(line.position, 'UNAVAILABLE', link, 'UNAVAILABLE');

    let onHand = BigInt(0);
    let reserved = BigInt(0);
    let oldest: Date | null = null;
    let fresh = !answer.value.incomplete;
    const warehouses: CrmStockWarehouseFigure[] = [];
    for (const b of balances) {
        const h = parseStockQuantity(b.onHand);
        const r = parseStockQuantity(b.reserved);
        if (h === null || r === null) return empty(line.position, 'UNAVAILABLE', link, 'UNEXPECTED_SHAPE');
        onHand += h;
        reserved += r;
        if (!oldest || b.sourceTime.getTime() < oldest.getTime()) oldest = b.sourceTime;
        if (b.notPromised || !isFreshStockFigure(b.sourceTime, now)) fresh = false;
        warehouses.push({
            warehouseCode: b.warehouseCode,
            lotCode: b.lotCode,
            onHand: formatStockQuantity(h),
            reserved: formatStockQuantity(r),
            available: formatStockQuantity(h - r),
            sourceTime: b.sourceTime,
        });
    }
    const sourceTime = oldest ?? answer.value.answeredAt;
    if (!isFreshStockFigure(sourceTime, now)) fresh = false;
    const available = onHand - reserved;
    const ordered = parseStockQuantity(line.quantity);
    warehouses.sort((a, b) => a.warehouseCode.localeCompare(b.warehouseCode) || (a.lotCode ?? '').localeCompare(b.lotCode ?? ''));
    return {
        position: line.position,
        state: fresh ? 'FRESH' : 'STALE',
        externalItemId: link.externalItemId,
        unitCode: link.providerUnitCode,
        onHand: formatStockQuantity(onHand),
        reserved: formatStockQuantity(reserved),
        available: formatStockQuantity(available),
        sufficient: fresh && ordered !== null ? available >= ordered : null,
        sourceTime,
        failure: null,
        warehouses,
    };
}
