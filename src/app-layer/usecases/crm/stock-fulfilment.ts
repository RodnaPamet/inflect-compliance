/**
 * What the stock provider delivered and took back on a sales order (Inflect
 * Business P10.2), as the order's page reads it: per order line what was
 * ordered, delivered, returned and the net, the same summed per unit, and
 * the latest movements CRM read for the order, refused ones included with
 * their reason. Delivered, returned and net are always shown apart, so ten
 * delivered and one returned reads as such, never as nine delivered.
 *
 * Sums are taken by the database over the APPLIED movements only (the
 * same sums the line trigger checks), so the page and the trigger never
 * disagree. Nothing here reads the provider; `stock-mirror.ts` writes these
 * rows.
 */
import type { CrmStockMovementKind, CrmStockMovementState } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { formatStockQuantity, parseStockQuantity } from '@/lib/crm/stock/quantity';
import type { LineTotals } from '@/lib/crm/stock/movements';

/** The movements an order's page shows, newest first. */
export const CRM_ORDER_MOVEMENTS_SHOWN = 50;

export interface CrmOrderFulfilmentLine {
    position: number;
    unitLabel: string;
    /** Decimal text. */
    ordered: string;
    delivered: string;
    returned: string;
    /** Delivered less returned. */
    net: string;
}

export interface CrmOrderFulfilmentTotal {
    unitLabel: string;
    ordered: string;
    delivered: string;
    returned: string;
    net: string;
}

export interface CrmOrderMovementLineView {
    position: number;
    externalItemId: string;
    unitCode: string;
    quantity: string;
    warehouseCode: string;
    lotCode: string | null;
    /** The order line it counted against: only on an applied movement. */
    orderLinePosition: number | null;
}

export interface CrmOrderMovementView {
    id: string;
    connectionId: string;
    sourceId: string;
    kind: CrmStockMovementKind | null;
    state: CrmStockMovementState;
    reasonCode: string | null;
    deliveryReference: string | null;
    /** When the provider says it happened. */
    occurredAt: Date;
    /** When CRM read it. */
    readAt: Date;
    lines: CrmOrderMovementLineView[];
}

export interface CrmOrderFulfilment {
    lines: CrmOrderFulfilmentLine[];
    totals: CrmOrderFulfilmentTotal[];
    movements: CrmOrderMovementView[];
    /** Whether the order has more movements than are shown. */
    truncated: boolean;
}

/** What the order's applied movements count per order line, summed by the database. */
export async function readOrderLineTotalsInTx(db: PrismaTx, tenantId: string, orderId: string): Promise<Map<number, LineTotals>> {
    const rows = await db.$queryRawUnsafe<{ position: number; delivered: string; returned: string }[]>(
        `SELECT l."orderLinePosition" AS "position",
                COALESCE(sum(l."quantity"::numeric) FILTER (WHERE m."kind" = 'DELIVERY'), 0)::text AS "delivered",
                COALESCE(sum(l."quantity"::numeric) FILTER (WHERE m."kind" = 'RETURN'), 0)::text AS "returned"
           FROM "CrmStockMovementLine" l
           JOIN "CrmStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
          WHERE l."tenantId" = $1 AND m."orderId" = $2 AND m."state" = 'APPLIED' AND l."orderLinePosition" IS NOT NULL
          GROUP BY l."orderLinePosition"`,
        tenantId,
        orderId,
    );
    const totals = new Map<number, LineTotals>();
    for (const row of rows) {
        totals.set(Number(row.position), {
            delivered: parseStockQuantity(trimScale(row.delivered)) ?? BigInt(0),
            returned: parseStockQuantity(trimScale(row.returned)) ?? BigInt(0),
        });
    }
    return totals;
}

/** A numeric's text without trailing zeros past the point (`10.000000` → `10`). */
function trimScale(value: string): string {
    return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

const movementSelect = {
    id: true,
    connectionId: true,
    sourceId: true,
    kind: true,
    state: true,
    reasonCode: true,
    deliveryReference: true,
    occurredAt: true,
    readAt: true,
    lines: {
        orderBy: { position: 'asc' },
        take: 100,
        select: {
            position: true,
            externalItemId: true,
            unitCode: true,
            quantity: true,
            warehouseCode: true,
            lotCode: true,
            orderLinePosition: true,
        },
    },
} as const;

/** The order's fulfilment as its page shows it. */
export async function readOrderFulfilmentInTx(
    db: PrismaTx,
    tenantId: string,
    orderId: string,
    orderLines: readonly { position: number; unitLabel: string; quantity: string }[],
): Promise<CrmOrderFulfilment> {
    const [totals, movements] = await Promise.all([
        readOrderLineTotalsInTx(db, tenantId, orderId),
        db.crmStockMovement.findMany({
            where: { tenantId, orderId },
            orderBy: [{ readAt: 'desc' }, { id: 'desc' }],
            take: CRM_ORDER_MOVEMENTS_SHOWN + 1,
            select: movementSelect,
        }),
    ]);
    const lines: CrmOrderFulfilmentLine[] = [];
    const byUnit = new Map<string, { ordered: bigint; delivered: bigint; returned: bigint }>();
    for (const line of orderLines) {
        const t = totals.get(line.position) ?? { delivered: BigInt(0), returned: BigInt(0) };
        const ordered = parseStockQuantity(line.quantity) ?? BigInt(0);
        lines.push({
            position: line.position,
            unitLabel: line.unitLabel,
            ordered: formatStockQuantity(ordered),
            delivered: formatStockQuantity(t.delivered),
            returned: formatStockQuantity(t.returned),
            net: formatStockQuantity(t.delivered - t.returned),
        });
        const u = byUnit.get(line.unitLabel) ?? { ordered: BigInt(0), delivered: BigInt(0), returned: BigInt(0) };
        u.ordered += ordered;
        u.delivered += t.delivered;
        u.returned += t.returned;
        byUnit.set(line.unitLabel, u);
    }
    return {
        lines,
        totals: [...byUnit.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([unitLabel, u]) => ({
                unitLabel,
                ordered: formatStockQuantity(u.ordered),
                delivered: formatStockQuantity(u.delivered),
                returned: formatStockQuantity(u.returned),
                net: formatStockQuantity(u.delivered - u.returned),
            })),
        movements: movements.slice(0, CRM_ORDER_MOVEMENTS_SHOWN).map((m) => ({
            id: m.id,
            connectionId: m.connectionId,
            sourceId: m.sourceId,
            kind: m.kind,
            state: m.state,
            reasonCode: m.reasonCode,
            deliveryReference: m.deliveryReference,
            occurredAt: m.occurredAt,
            readAt: m.readAt,
            lines: m.lines.map((l) => ({ ...l })),
        })),
        truncated: movements.length > CRM_ORDER_MOVEMENTS_SHOWN,
    };
}
