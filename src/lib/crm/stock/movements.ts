/**
 * Deliveries and returns read from the stock provider (Inflect Business
 * P10.2): reading one strictly, and deciding what it does to its order. Pure,
 * no I/O, so every rule is unit-tested; the usecase (`stock-mirror.ts`)
 * reads the provider, takes the order's locks and writes what this decides,
 * and the database holds the same limits again (trigger
 * `crm_stock_movement_line_guard`).
 *
 * A movement counts on its order only when the order is confirmed (or already
 * in fulfilment) and every line maps, through an EFFECTIVE item link of the
 * connection in the provider's unit, to exactly one order line of the linked
 * product in the product's unit. A delivery never takes an order line past
 * what was ordered (delivered less returned), and a return never returns more
 * than was delivered. A movement that does not fit is REFUSED with a reason,
 * never trimmed to fit: the provider's record stands as it is, and a person
 * reads the refusal.
 */
import type { CrmSalesOrderStatus } from '@prisma/client';
import { formatStockQuantity, parseStockQuantity } from './quantity';
import type { RawStockMovement } from './contract';

export const CRM_STOCK_MOVEMENT_KINDS = ['DELIVERY', 'RETURN'] as const;
export type CrmStockMovementKindName = (typeof CRM_STOCK_MOVEMENT_KINDS)[number];

/** Why a movement is refused. A CHECK holds the same list. */
export const CRM_STOCK_REFUSAL_REASONS = [
    'UNREADABLE',
    'UNKNOWN_ORDER',
    'ORDER_NOT_CONFIRMED',
    'ORDER_CANCELLED',
    'UNKNOWN_ITEM',
    'UNIT_MISMATCH',
    'ITEM_NOT_ON_ORDER',
    'AMBIGUOUS_LINE',
    'OVER_DELIVERY',
    'OVER_RETURN',
    'DUPLICATE_DELIVERY_REFERENCE',
    'DUPLICATE_SOURCE_ID',
] as const;
export type CrmStockRefusalReason = (typeof CRM_STOCK_REFUSAL_REASONS)[number];

/** The most lines one movement carries. */
export const CRM_STOCK_MOVEMENT_LINES_MAX = 100;

export const STOCK_SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const STOCK_ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/**
 * A provider's unit, warehouse and lot codes are its own words: one line of
 * text without a space at either end (`бр.`, `SOF/2`), as ERP and most
 * warehouses write them (P25.3c). The database's CHECKs hold the same lengths.
 */
export const STOCK_UNIT_CODE = /^[^\s\p{Cc}](?:[^\p{Cc}]{0,14}[^\s\p{Cc}])?$/u;
const WAREHOUSE_CODE = /^[^\s\p{Cc}](?:[^\p{Cc}]{0,30}[^\s\p{Cc}])?$/u;
const LOT_CODE = /^[^\s\p{Cc}](?:[^\p{Cc}]{0,62}[^\s\p{Cc}])?$/u;
const ONE_LINE = /^[^\u0000-\u001f\u007f]{1,100}$/;
const ORDER_REFERENCE = /^SO-(\d{1,9})$/i;

/**
 * The same reference as a POSIX pattern (case ignored), for a provider that
 * keeps other orders too and is asked only for CRM's.
 */
export const CRM_ORDER_REFERENCE_PATTERN = '^\\s*SO-[0-9]{1,9}\\s*$';

/** The order number an order reference names (`SO-0001` → 1), or null. */
export function orderNumberOfReference(reference: string): number | null {
    const m = ORDER_REFERENCE.exec(reference.trim());
    if (!m) return null;
    const n = Number(m[1]);
    return n >= 1 ? n : null;
}

/** A delivery reference compared without case or repeated spaces. */
export function foldDeliveryReference(reference: string): string {
    return reference.trim().replace(/\s+/g, ' ').toUpperCase();
}

export interface StockMovementLine {
    position: number;
    externalItemId: string;
    unitCode: string;
    /** The quantity as stored: decimal text with no trailing zeros. */
    quantity: string;
    units: bigint;
    warehouseCode: string;
    lotCode: string | null;
    /** The order line the provider says it is for, when it says. */
    orderLine: number | null;
}

export interface StockMovement {
    sourceId: string;
    kind: CrmStockMovementKindName;
    orderReference: string;
    deliveryReference: string | null;
    occurredAt: Date;
    lines: StockMovementLine[];
}

/**
 * A movement read: `ok` with every member in the documented shape, or not, in
 * which case `sourceId` is its key when it has a usable one (it is then kept,
 * refused as UNREADABLE) and null when it has none (CRM cannot key it, and
 * stops reading rather than skip it).
 */
export type ReadStockMovement =
    | { ok: true; movement: StockMovement }
    | { ok: false; sourceId: string | null; orderReference: string | null; occurredAt: Date | null };

function dateOf(value: unknown): Date | null {
    const d = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
}

function readLine(value: unknown, position: number): StockMovementLine | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.externalItemId !== 'string' || !STOCK_ITEM_ID.test(v.externalItemId)) return null;
    if (typeof v.unitCode !== 'string' || !STOCK_UNIT_CODE.test(v.unitCode)) return null;
    const units = parseStockQuantity(v.quantity);
    if (units === null || units <= BigInt(0)) return null;
    if (typeof v.warehouseCode !== 'string' || !WAREHOUSE_CODE.test(v.warehouseCode)) return null;
    const lot = v.lotCode ?? null;
    if (lot !== null && (typeof lot !== 'string' || !LOT_CODE.test(lot))) return null;
    const orderLine = v.orderLine ?? null;
    if (orderLine !== null && (typeof orderLine !== 'number' || !Number.isInteger(orderLine) || orderLine < 1 || orderLine > 100)) return null;
    return {
        position,
        externalItemId: v.externalItemId,
        unitCode: v.unitCode,
        quantity: formatStockQuantity(units),
        units,
        warehouseCode: v.warehouseCode,
        lotCode: lot,
        orderLine,
    };
}

/** Reads one movement strictly. */
export function readStockMovement(raw: RawStockMovement): ReadStockMovement {
    const sourceId = typeof raw.sourceId === 'string' && STOCK_SOURCE_ID.test(raw.sourceId) ? raw.sourceId : null;
    const orderReference = typeof raw.orderReference === 'string' && ONE_LINE.test(raw.orderReference.trim())
        ? raw.orderReference.trim()
        : null;
    const occurredAt = dateOf(raw.occurredAt);
    const refused = { ok: false as const, sourceId, orderReference, occurredAt };
    if (sourceId === null || orderReference === null || occurredAt === null) return refused;
    if (raw.kind !== 'DELIVERY' && raw.kind !== 'RETURN') return refused;
    const delivery = raw.deliveryReference ?? null;
    if (delivery !== null && (typeof delivery !== 'string' || !ONE_LINE.test(delivery.trim()))) return refused;
    if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > CRM_STOCK_MOVEMENT_LINES_MAX) return refused;
    const lines: StockMovementLine[] = [];
    for (const [i, value] of raw.lines.entries()) {
        const line = readLine(value, i + 1);
        if (!line) return refused;
        lines.push(line);
    }
    return {
        ok: true,
        movement: {
            sourceId,
            kind: raw.kind,
            orderReference,
            deliveryReference: delivery === null ? null : delivery.trim(),
            occurredAt,
            lines,
        },
    };
}

// ─── Deciding what a movement does to its order ───────────────────────────

export interface PlanOrderLine {
    position: number;
    productId: string | null;
    unitLabel: string;
    /** Decimal text, as the revision line keeps it. */
    quantity: string;
}

export interface PlanOrder {
    status: CrmSalesOrderStatus;
    lines: readonly PlanOrderLine[];
}

/** An effective item link of the movement's connection. */
export interface PlanLink {
    externalItemId: string;
    providerUnitCode: string;
    productId: string;
    unitLabel: string;
}

/** What the order's applied movements already counted, per order line. */
export interface LineTotals {
    delivered: bigint;
    returned: bigint;
}

export interface PlanPrior {
    totals: ReadonlyMap<number, LineTotals>;
    /** `<kind>:<folded delivery reference>` of every movement already applied to the order. */
    deliveryReferences: ReadonlySet<string>;
    /**
     * `<kind>:<source id>` of a movement already applied to the order under
     * this movement's source id, through ANY connection (P10.H). The same
     * connection never reads one twice (its source ids are unique), but a
     * second connection to the same stock system does when the read adapter
     * is switched with events pending: the movement is the same one, so it
     * counts once whatever its delivery reference says.
     */
    sourceIds: ReadonlySet<string>;
}

export type StockMovementPlan =
    | {
          state: 'APPLIED';
          /** The order line each movement line counts against, in movement line order. */
          targets: number[];
          /** The order's totals once it counts. */
          totals: Map<number, LineTotals>;
          /** The order's status once it counts. */
          toStatus: CrmSalesOrderStatus;
      }
    | { state: 'REJECTED'; reason: CrmStockRefusalReason };

const FULFILMENT_FROM: readonly CrmSalesOrderStatus[] = ['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED'];

function refuse(reason: CrmStockRefusalReason): StockMovementPlan {
    return { state: 'REJECTED', reason };
}

/**
 * The order's fulfilment status from its totals: FULFILLED when every tracked
 * line holds exactly what was ordered (delivered less returned), otherwise
 * PARTIALLY_FULFILLED (something was delivered). A tracked line is one with a
 * product linked on the connection, or one a movement already counted on;
 * a line of a service nobody delivers is not waited for.
 */
export function fulfilmentStatusOf(
    order: PlanOrder,
    links: readonly PlanLink[],
    totals: ReadonlyMap<number, LineTotals>,
): 'PARTIALLY_FULFILLED' | 'FULFILLED' {
    const linkedProducts = new Set(links.map((l) => l.productId));
    let tracked = 0;
    for (const line of order.lines) {
        const t = totals.get(line.position);
        const isTracked = (line.productId !== null && linkedProducts.has(line.productId)) || t !== undefined;
        if (!isTracked) continue;
        tracked += 1;
        const ordered = parseStockQuantity(line.quantity);
        const net = t ? t.delivered - t.returned : BigInt(0);
        if (ordered === null || net !== ordered) return 'PARTIALLY_FULFILLED';
    }
    return tracked > 0 ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
}

/** What a readable movement does to its order (null: no order by that reference). */
export function planStockMovement(
    movement: StockMovement,
    order: PlanOrder | null,
    links: readonly PlanLink[],
    prior: PlanPrior,
): StockMovementPlan {
    if (!order) return refuse('UNKNOWN_ORDER');
    if (order.status === 'CANCELLED') return refuse('ORDER_CANCELLED');
    if (!FULFILMENT_FROM.includes(order.status)) return refuse('ORDER_NOT_CONFIRMED');

    const linkByItem = new Map(links.map((l) => [l.externalItemId, l]));
    const targets: number[] = [];
    for (const line of movement.lines) {
        const link = linkByItem.get(line.externalItemId);
        if (!link) return refuse('UNKNOWN_ITEM');
        if (link.providerUnitCode !== line.unitCode) return refuse('UNIT_MISMATCH');
        const candidates = order.lines.filter((ol) => ol.productId === link.productId);
        const chosen = line.orderLine === null ? candidates : candidates.filter((ol) => ol.position === line.orderLine);
        if (chosen.length === 0) return refuse('ITEM_NOT_ON_ORDER');
        if (chosen.length > 1) return refuse('AMBIGUOUS_LINE');
        if (chosen[0].unitLabel !== link.unitLabel) return refuse('UNIT_MISMATCH');
        targets.push(chosen[0].position);
    }

    if (movement.deliveryReference !== null
        && prior.deliveryReferences.has(`${movement.kind}:${foldDeliveryReference(movement.deliveryReference)}`)) {
        return refuse('DUPLICATE_DELIVERY_REFERENCE');
    }
    if (prior.sourceIds.has(`${movement.kind}:${movement.sourceId}`)) return refuse('DUPLICATE_SOURCE_ID');

    const totals = new Map<number, LineTotals>();
    for (const [position, t] of prior.totals) totals.set(position, { ...t });
    for (const [i, line] of movement.lines.entries()) {
        const position = targets[i];
        const t = totals.get(position) ?? { delivered: BigInt(0), returned: BigInt(0) };
        if (movement.kind === 'DELIVERY') t.delivered += line.units;
        else t.returned += line.units;
        totals.set(position, t);
    }
    for (const position of new Set(targets)) {
        const t = totals.get(position)!;
        const ordered = parseStockQuantity(order.lines.find((ol) => ol.position === position)!.quantity);
        if (t.returned > t.delivered) return refuse('OVER_RETURN');
        if (ordered === null || t.delivered - t.returned > ordered) return refuse('OVER_DELIVERY');
    }
    return { state: 'APPLIED', targets, totals, toStatus: fulfilmentStatusOf(order, links, totals) };
}
