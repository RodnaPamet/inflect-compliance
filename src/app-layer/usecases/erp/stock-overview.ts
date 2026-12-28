/**
 * The stock list (Inflect Business P25.2c): each item that lies in a
 * warehouse ERP keeps, or is on its way to one, with its figures per
 * warehouse. Read only, under `erp_inventory.view`, and it carries no price.
 *
 * It says what `getErpStockAvailability` says, for a page of items at once:
 * the same sums, the same labels, today's date in Europe/Sofia for expiry. A
 * warehouse another system keeps has no figure here; it is named once, in
 * `external`, never as a row of zeroes. A frozen one shows what was
 * confirmed when it was frozen, and when that was.
 *
 * @module usecases/erp/stock-overview
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { erpNameKey } from '@/lib/erp/normalize';
import { stockDayOf } from '@/lib/erp/stock';
import { assertErpInventory, erpPageSize, isErpRecordId } from './policy';
import { quantityText, warehousesWithWriter } from './stock-reads';

export interface ErpStockOverviewQuery { warehouseId?: string; q?: string; cursor?: string; pageSize?: number }

export interface ErpStockOverviewRow {
    /** One item in one warehouse. */
    id: string;
    itemId: string;
    sku: string;
    itemLabel: string;
    unitCode: string;
    warehouseId: string;
    warehouseCode: string;
    warehouseLabel: string;
    label: 'LIVE' | 'FROZEN';
    /** When a frozen warehouse's figures were confirmed; null for a live one. */
    confirmedAt: string | null;
    onHand: string;
    reserved: string;
    quarantined: string;
    expired: string;
    available: string;
    inTransit: string;
}

interface FigureRow { itemId: string; warehouseId: string; onHand: string; reserved: string; quarantined: string; expired: string; available: string }

/** `%text%` with the pattern characters of the text itself taken literally. */
const contains = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The stock list, a page of ITEMS at a time (`nextCursor` is an item), each
 * with a row per warehouse where it lies or is expected.
 */
export async function listErpStockOverview(ctx: RequestContext, query: ErpStockOverviewQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockBalance', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    const labelKey = query.q ? erpNameKey(query.q) : '';
    return runInTenantContext(ctx, async (db) => {
        const warehouses = await warehousesWithWriter(db, ctx, query.warehouseId);
        const asOf = new Date();
        const kept = new Map(warehouses.flatMap((w) => (w.label === 'EXTERNAL' ? [] : [[w.id, { ...w, label: w.label }] as const])));
        const keptIds = [...kept.keys()];
        const items = await db.$queryRawUnsafe<{ id: string; sku: string; itemLabel: string; unitCode: string }[]>(
            `SELECT i."id", i."sku", i."itemLabel", u."unitCode"
               FROM "ErpItem" i
               JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
              WHERE i."tenantId" = $1 AND i."itemKind" = 'GOODS'
                AND ($3::text IS NULL OR i."itemLabelKey" LIKE $3 OR i."sku" ILIKE $4)
                AND ($5::text IS NULL OR (i."sku", i."id") > (SELECT c."sku", c."id" FROM "ErpItem" c WHERE c."tenantId" = $1 AND c."id" = $5))
                AND (EXISTS (SELECT 1 FROM "ErpStockBalance" b
                              WHERE b."tenantId" = $1 AND b."itemId" = i."id" AND b."warehouseId" = ANY ($2::text[]) AND b."onHand" > 0)
                  OR EXISTS (SELECT 1 FROM "ErpStockTransferLine" l
                               JOIN "ErpStockTransfer" t ON t."tenantId" = l."tenantId" AND t."id" = l."transferId"
                              WHERE l."tenantId" = $1 AND l."itemId" = i."id" AND t."status" <> 'COMPLETED'
                                AND t."toWarehouseId" = ANY ($2::text[]) AND l."sent" > l."received"))
              ORDER BY i."sku", i."id" LIMIT ${take + 1}`,
            ctx.tenantId, keptIds, labelKey ? contains(labelKey) : null, labelKey ? contains(query.q?.trim() ?? '') : null,
            query.cursor && isErpRecordId(query.cursor) ? query.cursor : null,
        );
        const page = items.slice(0, take);
        const itemIds = page.map((i) => i.id);
        const figures = await db.$queryRawUnsafe<FigureRow[]>(
            `SELECT x."itemId", x."warehouseId", sum(x."onHand")::text AS "onHand", sum(x."reserved")::text AS "reserved",
                    sum(CASE WHEN x.held THEN x."onHand" ELSE 0 END)::text AS "quarantined",
                    sum(CASE WHEN x.late AND NOT x.held THEN x."onHand" ELSE 0 END)::text AS "expired",
                    sum(CASE WHEN x.held OR x.late THEN 0 ELSE x."onHand" - x."reserved" END)::text AS "available"
               FROM (SELECT b."itemId", b."warehouseId", b."onHand", b."reserved", n."binUse" <> 'STORAGE' AS held,
                            coalesce(l."expiryDay" < $4::date, false) AS late
                       FROM "ErpStockBalance" b
                       JOIN "ErpBin" n ON n."tenantId" = b."tenantId" AND n."id" = b."binId"
                       LEFT JOIN "ErpStockLot" l ON l."tenantId" = b."tenantId" AND l."id" = b."lotId"
                      WHERE b."tenantId" = $1 AND b."itemId" = ANY ($2::text[]) AND b."warehouseId" = ANY ($3::text[]) AND b."onHand" > 0) x
              GROUP BY x."itemId", x."warehouseId"`,
            ctx.tenantId, itemIds, keptIds, stockDayOf(asOf),
        );
        const moving = await db.$queryRawUnsafe<{ itemId: string; warehouseId: string; inTransit: string }[]>(
            `SELECT l."itemId", t."toWarehouseId" AS "warehouseId", sum(l."sent" - l."received")::text AS "inTransit"
               FROM "ErpStockTransfer" t
               JOIN "ErpStockTransferLine" l ON l."tenantId" = t."tenantId" AND l."transferId" = t."id"
              WHERE t."tenantId" = $1 AND l."itemId" = ANY ($2::text[]) AND t."status" <> 'COMPLETED' AND t."toWarehouseId" = ANY ($3::text[])
              GROUP BY 1, 2 HAVING sum(l."sent" - l."received") > 0`,
            ctx.tenantId, itemIds, keptIds,
        );
        const pair = (itemId: string, warehouseId: string): string => `${itemId}.${warehouseId}`;
        const byPair = new Map(figures.map((f) => [pair(f.itemId, f.warehouseId), f]));
        const onTheWay = new Map(moving.map((m) => [pair(m.itemId, m.warehouseId), m.inTransit]));
        const rows = page.flatMap((item) =>
            [...kept.values()].flatMap((w): ErpStockOverviewRow[] => {
                const id = pair(item.id, w.id);
                const f = byPair.get(id);
                const expected = onTheWay.get(id);
                if (!f && !expected) return [];
                return [{
                    id, itemId: item.id, sku: item.sku, itemLabel: item.itemLabel, unitCode: item.unitCode,
                    warehouseId: w.id, warehouseCode: w.warehouseCode, warehouseLabel: w.warehouseLabel, label: w.label,
                    confirmedAt: w.label === 'FROZEN' ? (w.frozenAt?.toISOString() ?? null) : null,
                    onHand: quantityText(f?.onHand ?? '0'), reserved: quantityText(f?.reserved ?? '0'), quarantined: quantityText(f?.quarantined ?? '0'),
                    expired: quantityText(f?.expired ?? '0'), available: quantityText(f?.available ?? '0'), inTransit: quantityText(expected ?? '0'),
                }];
            }),
        );
        return {
            asOf: asOf.toISOString(),
            items: rows,
            /** Warehouses another system keeps: ERP has no figure for them. */
            external: warehouses.flatMap((w) =>
                w.label === 'EXTERNAL' ? [{ warehouseId: w.id, warehouseCode: w.warehouseCode, warehouseLabel: w.warehouseLabel, externalSystem: w.externalSystem }] : [],
            ),
            nextCursor: items.length > take ? page[page.length - 1].id : null,
        };
    });
}

export type ErpStockOverview = Awaited<ReturnType<typeof listErpStockOverview>>;
