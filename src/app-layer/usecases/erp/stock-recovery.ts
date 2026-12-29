/**
 * What somebody needs to put a warehouse right, and whether any unit was lost
 * (Inflect Business P25.2b). Reads only, under `erp_inventory.view`.
 *
 * - The recovery read is one warehouse: its balances against its journal, the
 *   last movement it recorded, what is still on its way to or from it, and
 *   what was reported missing.
 * - The conservation read is the whole company, per item: what lies in every
 *   warehouse plus what is on the way is what the journal let in and out.
 *   Transfers move units between the two and create none.
 *
 * A figure that cannot be judged says so: a warehouse with no movement is
 * `EMPTY`, not reconciled, and a list cut at its limit is `truncated`.
 *
 * @module usecases/erp/stock-recovery
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { stockConservationState } from '@/lib/erp/stock-transfers';
import { quantityText, reconcileWarehouseInTx, warehousesWithWriter } from './stock-reads';
import { EXCEPTION_SELECT, exceptionView, TRANSFER_SELECT, transferRowView } from './stock-transfer-records';
import { assertErpInventory, erpPageSize, isErpRecordId } from './policy';

/** The most open transfers and exceptions a recovery read names. */
const OPEN_MAX = 200;

function capped<T>(rows: readonly T[]): { items: T[]; truncated: boolean } {
    return { items: rows.slice(0, OPEN_MAX), truncated: rows.length > OPEN_MAX };
}

/** One warehouse, as somebody putting it right reads it. */
export async function getErpWarehouseRecovery(ctx: RequestContext, warehouseId: string) {
    await assertErpInventory(ctx, 'view', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    return runInTenantContext(ctx, async (db) => {
        const [warehouse] = await warehousesWithWriter(db, ctx, warehouseId);
        const reconciliation = await reconcileWarehouseInTx(db, ctx, warehouseId);
        const lastMovement = await db.erpStockMovement.findFirst({
            where: { tenantId: ctx.tenantId, warehouseId }, orderBy: { movementNumber: 'desc' },
            select: { id: true, movementNumber: true, kind: true, occurredAt: true, recordedAt: true },
        });
        const open = { tenantId: ctx.tenantId, status: { not: 'COMPLETED' as const } };
        const transfersIn = await db.erpStockTransfer.findMany({
            where: { ...open, toWarehouseId: warehouseId }, orderBy: { transferNumber: 'asc' }, take: OPEN_MAX + 1, select: TRANSFER_SELECT,
        });
        const transfersOut = await db.erpStockTransfer.findMany({
            where: { ...open, fromWarehouseId: warehouseId }, orderBy: { transferNumber: 'asc' }, take: OPEN_MAX + 1, select: TRANSFER_SELECT,
        });
        const exceptions = await db.erpStockException.findMany({
            where: { tenantId: ctx.tenantId, state: 'OPEN', OR: [{ warehouseId }, { transfer: { fromWarehouseId: warehouseId } }] },
            orderBy: { exceptionNumber: 'asc' }, take: OPEN_MAX + 1, select: EXCEPTION_SELECT,
        });
        return {
            warehouse: { id: warehouse.id, warehouseCode: warehouse.warehouseCode, warehouseLabel: warehouse.warehouseLabel, status: warehouse.status },
            label: warehouse.label,
            /** The last time its figures were confirmed, while it is frozen. */
            confirmedAt: warehouse.label === 'FROZEN' ? (warehouse.frozenAt?.toISOString() ?? null) : null,
            freezeCode: warehouse.freezeCode,
            reconciliation, lastMovement,
            transfersIn: capped(transfersIn.map(transferRowView)), transfersOut: capped(transfersOut.map(transferRowView)),
            openExceptions: capped(exceptions.map((e) => exceptionView(ctx, e))),
        };
    });
}

/** Per item, whether every unit the journal let in is in a warehouse, on its way, or let out again. */
export async function getErpStockConservation(ctx: RequestContext, query: { itemId?: string; cursor?: string; pageSize?: number } = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockBalance', query.itemId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const asOf = new Date();
        const items = await db.$queryRawUnsafe<{ id: string; sku: string; unitCode: string }[]>(
            `SELECT i."id", i."sku", u."unitCode" FROM "ErpItem" i JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
              WHERE i."tenantId" = $1 AND ($3::text IS NULL OR i."id" > $3)
                AND CASE WHEN $2::text IS NOT NULL THEN i."id" = $2
                    ELSE EXISTS (SELECT 1 FROM "ErpStockMovementLine" l WHERE l."tenantId" = i."tenantId" AND l."itemId" = i."id") END
              ORDER BY i."id" LIMIT ${take + 1}`,
            ctx.tenantId, query.itemId ?? null, query.cursor ?? null,
        );
        if (query.itemId && !query.cursor && items.length === 0) throw notFound('Item not found.');
        const page = items.slice(0, take);
        // One statement, so every figure is of one moment.
        const rows = await db.$queryRawUnsafe<
            { itemId: string; onHand: string | null; elsewhere: string | null; inTransit: string | null; missing: string | null; journal: string | null; lines: number }[]
        >(
            `WITH j AS (SELECT "itemId", sum("onHandDelta") FILTER (WHERE "kind" NOT IN ('TRANSFER_OUT', 'TRANSFER_IN')) AS net, count(*)::int AS n
                          FROM "ErpStockMovementLine" WHERE "tenantId" = $1 AND "itemId" = ANY ($2::text[]) GROUP BY 1),
                  b AS (SELECT s."itemId", sum(s."onHand") AS total, sum(s."onHand") FILTER (WHERE a."id" IS NULL) AS elsewhere
                          FROM "ErpStockBalance" s
                          LEFT JOIN "ErpStockAuthority" a ON a."tenantId" = s."tenantId" AND a."warehouseId" = s."warehouseId"
                               AND a."validTo" IS NULL AND a."writer" = 'ERP'
                         WHERE s."tenantId" = $1 AND s."itemId" = ANY ($2::text[]) GROUP BY 1),
                  t AS (SELECT "itemId", sum("sent" - "received") AS moving
                          FROM "ErpStockTransferLine" WHERE "tenantId" = $1 AND "itemId" = ANY ($2::text[]) GROUP BY 1),
                  x AS (SELECT "itemId", sum("quantity") AS missing
                          FROM "ErpStockException" WHERE "tenantId" = $1 AND "itemId" = ANY ($2::text[]) AND "state" = 'OPEN' GROUP BY 1)
             SELECT i AS "itemId", b.total::text AS "onHand", b.elsewhere::text AS "elsewhere", t.moving::text AS "inTransit", x.missing::text AS "missing",
                    j.net::text AS "journal", coalesce(j.n, 0) AS "lines"
               FROM unnest($2::text[]) AS i
               LEFT JOIN j ON j."itemId" = i LEFT JOIN b ON b."itemId" = i LEFT JOIN t ON t."itemId" = i LEFT JOIN x ON x."itemId" = i`,
            ctx.tenantId, page.map((i) => i.id),
        );
        const byItem = new Map(rows.map((r) => [r.itemId, r]));
        const answer = page.map((item) => {
            const r = byItem.get(item.id);
            const of = (value: string | null | undefined): bigint => quantityOf(value ?? '0');
            const onHand = of(r?.onHand);
            const inTransit = of(r?.inTransit);
            const journal = of(r?.journal);
            return {
                itemId: item.id, sku: item.sku, unitCode: item.unitCode, state: stockConservationState({ onHand, inTransit, journal, lines: r?.lines ?? 0 }),
                /** In every warehouse whose journal ERP holds. */
                onHand: formatQuantity(onHand),
                /** The part of `onHand` in warehouses another system has taken back since: ERP's last figure, not today's. */
                handedBack: quantityText(r?.elsewhere ?? '0'),
                inTransit: formatQuantity(inTransit),
                /** The part of `inTransit` reported missing and not resolved. */
                missing: quantityText(r?.missing ?? '0'),
                journal: formatQuantity(journal), accounted: formatQuantity(onHand + inTransit),
            };
        });
        return { asOf: asOf.toISOString(), items: answer, nextCursor: items.length > take ? answer[answer.length - 1].itemId : null };
    });
}
