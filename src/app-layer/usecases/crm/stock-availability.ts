/**
 * What the stock provider holds for an order's lines (Inflect Business
 * P10.2). Read live from the workspace's connection in use when asked, never
 * kept: each line's linked item, on hand less the provider's own
 * reservations, with the time every figure is from. The rules for a line
 * (FRESH, STALE, UNAVAILABLE, NOT_LINKED, UNIT_MISMATCH) are the pure
 * `lineAvailability` in `src/lib/crm/stock/availability.ts`.
 *
 * Whoever sees the order reads its availability (`crm.view` and the order's
 * visibility, which is its deal's). The provider is asked outside any
 * transaction. A provider that does not answer reads UNAVAILABLE for every
 * linked line, never zero; a stale figure is shown with its time and promises
 * nothing. CRM reserves nothing and writes nothing to the stock system: the
 * provider's own reservation is the only one that counts, so a seller's FRESH
 * "enough" is the provider's figure at its time, not a promise to the
 * customer.
 *
 * `CRM_STOCK_REFRESH_ACTIVE` is the brake on reading the provider: off, this
 * is 409 `CRM_STOCK_REFRESH_PAUSED`.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { CRM_STOCK_REFRESH_ACTIVE } from '@/lib/crm/order-brake';
import type { StockItemAvailability, StockResult } from '@/lib/crm/stock/contract';
import { lineAvailability, type CrmStockLineAvailability } from '@/lib/crm/stock/availability';
import { stockAdapterFor } from '@/lib/crm/stock/resolve';
import { assertCrm } from './policy';
import { readVisibleOrder } from './orders';
import { readStockConnectionInUse, syntheticStockSourceFor } from './stock-connections';

export interface CrmOrderLineAvailability extends CrmStockLineAvailability {
    lineLabel: string;
    unitLabel: string;
    /** The ordered quantity, decimal text. */
    quantity: string;
    productId: string | null;
}

export interface CrmOrderAvailability {
    orderId: string;
    /** The connection asked, or null when the workspace has none in use (every line is then NOT_LINKED). */
    connection: { id: string; connectionLabel: string; provider: string } | null;
    /** When CRM asked. */
    readAt: Date;
    lines: CrmOrderLineAvailability[];
}

/** Refuse a read of the provider while the brake is on. */
export function assertStockRefreshActive(): void {
    if (!CRM_STOCK_REFRESH_ACTIVE) {
        throw new ConflictError('Reading the stock system is paused.', { reason: 'CRM_STOCK_REFRESH_PAUSED' });
    }
}

/** Every line of an order the caller sees, with what the stock provider holds of its item now. */
export async function getCrmOrderAvailability(ctx: RequestContext, orderId: string): Promise<CrmOrderAvailability> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder', orderId);
    assertStockRefreshActive();
    const read = await runInTenantContext(ctx, async (db) => {
        const order = await readVisibleOrder(db, ctx, orderId);
        const [lines, connection] = await Promise.all([
            db.crmSalesOrderLine.findMany({
                where: { tenantId: ctx.tenantId, orderId: order.id },
                orderBy: { position: 'asc' },
                take: 100,
                select: { position: true, productId: true, lineLabel: true, unitLabel: true, quantity: true },
            }),
            readStockConnectionInUse(db, ctx.tenantId),
        ]);
        const productIds = [...new Set(lines.map((l) => l.productId).filter((p): p is string => p !== null))];
        const links = connection && productIds.length > 0
            ? await db.crmStockItemLink.findMany({
                  where: { tenantId: ctx.tenantId, connectionId: connection.id, state: 'EFFECTIVE', productId: { in: productIds } },
                  take: 100,
                  select: { productId: true, externalItemId: true, providerUnitCode: true, unitLabel: true },
              })
            : [];
        return { order, lines, connection, links };
    });

    const linkByProduct = new Map(read.links.map((l) => [l.productId, l]));
    const itemIds = [...new Set(read.links.map((l) => l.externalItemId))];
    let answers: StockResult<StockItemAvailability[]> | null = null;
    if (read.connection && itemIds.length > 0) {
        const adapter = stockAdapterFor(ctx, read.connection, syntheticStockSourceFor(ctx, read.connection.id));
        try {
            answers = await adapter.readAvailability(itemIds);
        } catch {
            answers = { ok: false, failure: 'UNAVAILABLE' };
        }
    }
    const now = new Date();
    const answerOf = (externalItemId: string): StockResult<StockItemAvailability> | null => {
        if (!answers) return null;
        if (!answers.ok) return answers;
        const one = answers.value.find((a) => a.externalItemId === externalItemId);
        return one ? { ok: true, value: one } : { ok: false, failure: 'UNEXPECTED_SHAPE' };
    };
    return {
        orderId: read.order.id,
        connection: read.connection
            ? { id: read.connection.id, connectionLabel: read.connection.connectionLabel, provider: read.connection.provider }
            : null,
        readAt: now,
        lines: read.lines.map((line) => {
            const link = line.productId ? linkByProduct.get(line.productId) ?? null : null;
            return {
                ...lineAvailability(line, link, link ? answerOf(link.externalItemId) : null, now),
                lineLabel: line.lineLabel,
                unitLabel: line.unitLabel,
                quantity: line.quantity,
                productId: line.productId,
            };
        }),
    };
}
