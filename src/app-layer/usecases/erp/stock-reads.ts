/**
 * Reading ERP's stock (Inflect Business P25.2a), all under
 * `erp_inventory.view`.
 *
 * A figure says whose it is and as of when. A warehouse another system keeps
 * has NO ERP figure: it reads `EXTERNAL` with null, never zero and never
 * ERP's old balance. A frozen warehouse shows the figures confirmed when it
 * was frozen, labelled so, because nobody can promise its stock now.
 *
 * Quarantined and expired stock is on hand and never available; expiry is
 * judged on today's date in Europe/Sofia, as a reservation judges it.
 *
 * @module usecases/erp/stock-reads
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { formatQuantity, quantityOf, tryQuantity } from '@/lib/erp/quantity';
import { stockDayOf, type StockMovementKind } from '@/lib/erp/stock';
import { readStockMovementInTx, stockMovementView, type StockMovementView } from './stock-journal';
import { assertErpInventory, erpPageSize, isErpRecordId } from './policy';

/** The most warehouses an availability read lists. */
const WAREHOUSES_MAX = 500;
/** How many differences a reconciliation names; the count is always whole. */
const DIFFERENCES_MAX = 200;

export type StockFigureLabel = 'LIVE' | 'FROZEN' | 'EXTERNAL';

interface PageQuery { cursor?: string; pageSize?: number }

/** A sum the database answered, as a quantity. */
export const quantityText = (value: string): string => formatQuantity(tryQuantity(value) ?? BigInt(0));

/** The warehouses asked for, each with who keeps its stock now. */
export async function warehousesWithWriter(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, warehouseId?: string) {
    const warehouses = await db.erpWarehouse.findMany({
        where: { tenantId: ctx.tenantId, ...(warehouseId ? { id: warehouseId } : { status: { not: 'ARCHIVED' as const } }) },
        select: { id: true, warehouseCode: true, warehouseLabel: true, status: true, frozenAt: true, freezeCode: true },
        orderBy: { warehouseCode: 'asc' },
        take: WAREHOUSES_MAX,
    });
    if (warehouseId && warehouses.length === 0) throw notFound('Warehouse not found.');
    const windows = await db.erpStockAuthority.findMany({
        where: { tenantId: ctx.tenantId, warehouseId: { in: warehouses.map((w) => w.id) }, validTo: null },
        select: { warehouseId: true, writer: true, externalSystem: true },
        take: WAREHOUSES_MAX,
    });
    const open = new Map(windows.map((w) => [w.warehouseId, w]));
    return warehouses.map((w) => {
        const writer = open.get(w.id);
        const label: StockFigureLabel = writer?.writer !== 'ERP' ? 'EXTERNAL' : w.status === 'FROZEN' ? 'FROZEN' : 'LIVE';
        return { ...w, label, externalSystem: writer?.externalSystem ?? null };
    });
}

export interface StockAvailabilityRow {
    warehouseId: string;
    warehouseCode: string;
    warehouseLabel: string;
    /** LIVE, FROZEN (as confirmed at `confirmedAt`) or EXTERNAL (no ERP figure). */
    label: StockFigureLabel;
    source: string | null;
    /** When this was read. */
    asOf: string;
    confirmedAt: string | null;
    lastMovementAt: string | null;
    figures: { onHand: string; reserved: string; quarantined: string; expired: string; available: string } | null;
    /** On its way here from another warehouse, missing units included; in no warehouse's `figures`. Null where ERP keeps no figure. */
    inTransit: string | null;
}

/** One item's stock in every warehouse in use, or in one. */
export async function getErpStockAvailability(ctx: RequestContext, query: { itemId: string; warehouseId?: string }) {
    await assertErpInventory(ctx, 'view', 'ErpStockBalance', query.itemId);
    if (!isErpRecordId(query.itemId)) throw notFound('Item not found.');
    return runInTenantContext(ctx, async (db) => {
        const item = await db.erpItem.findFirst({
            where: { tenantId: ctx.tenantId, id: query.itemId },
            select: { id: true, sku: true, itemLabel: true, unit: { select: { unitCode: true } }, stockRule: { select: { tracking: true, expiryTracked: true } } },
        });
        if (!item) throw notFound('Item not found.');
        const warehouses = await warehousesWithWriter(db, ctx, query.warehouseId);
        const asOf = new Date();
        const rows = await db.$queryRawUnsafe<
            { warehouseId: string; onHand: string; reserved: string; quarantined: string; expired: string; available: string; lastMovementAt: Date }[]
        >(
            `SELECT x."warehouseId", sum(x."onHand")::text AS "onHand", sum(x."reserved")::text AS "reserved",
                    sum(CASE WHEN x.held THEN x."onHand" ELSE 0 END)::text AS "quarantined",
                    sum(CASE WHEN x.late AND NOT x.held THEN x."onHand" ELSE 0 END)::text AS "expired",
                    sum(CASE WHEN x.held OR x.late THEN 0 ELSE x."onHand" - x."reserved" END)::text AS "available",
                    max(x."lastMovementAt") AS "lastMovementAt"
               FROM (SELECT b."warehouseId", b."onHand", b."reserved", b."lastMovementAt", n."binUse" <> 'STORAGE' AS held,
                            coalesce(l."expiryDay" < $4::date, false) AS late
                       FROM "ErpStockBalance" b
                       JOIN "ErpBin" n ON n."tenantId" = b."tenantId" AND n."id" = b."binId"
                       LEFT JOIN "ErpStockLot" l ON l."tenantId" = b."tenantId" AND l."id" = b."lotId"
                      WHERE b."tenantId" = $1 AND b."itemId" = $2 AND b."warehouseId" = ANY ($3::text[])) x
              GROUP BY x."warehouseId"`,
            ctx.tenantId, item.id, warehouses.filter((w) => w.label !== 'EXTERNAL').map((w) => w.id), stockDayOf(asOf),
        );
        const byWarehouse = new Map(rows.map((r) => [r.warehouseId, r]));
        const moving = await db.$queryRawUnsafe<{ warehouseId: string; inTransit: string }[]>(
            `SELECT t."toWarehouseId" AS "warehouseId", sum(l."sent" - l."received")::text AS "inTransit"
               FROM "ErpStockTransfer" t
               JOIN "ErpStockTransferLine" l ON l."tenantId" = t."tenantId" AND l."transferId" = t."id"
              WHERE t."tenantId" = $1 AND l."itemId" = $2 AND t."status" <> 'COMPLETED' AND t."toWarehouseId" = ANY ($3::text[])
              GROUP BY 1`,
            ctx.tenantId, item.id, warehouses.map((w) => w.id),
        );
        const onTheWay = new Map(moving.map((m) => [m.warehouseId, m.inTransit]));
        const answer = warehouses.map((w): StockAvailabilityRow => {
            const r = byWarehouse.get(w.id);
            return {
                warehouseId: w.id, warehouseCode: w.warehouseCode, warehouseLabel: w.warehouseLabel, label: w.label,
                source: w.label === 'EXTERNAL' ? w.externalSystem : 'ERP',
                asOf: asOf.toISOString(),
                confirmedAt: w.label === 'FROZEN' ? (w.frozenAt?.toISOString() ?? null) : null,
                lastMovementAt: r?.lastMovementAt.toISOString() ?? null,
                figures:
                    w.label === 'EXTERNAL'
                        ? null
                        : {
                              onHand: quantityText(r?.onHand ?? '0'), reserved: quantityText(r?.reserved ?? '0'),
                              quarantined: quantityText(r?.quarantined ?? '0'), expired: quantityText(r?.expired ?? '0'),
                              available: quantityText(r?.available ?? '0'),
                          },
                inTransit: w.label === 'EXTERNAL' ? null : quantityText(onTheWay.get(w.id) ?? '0'),
            };
        });
        const total = (of: (row: StockAvailabilityRow) => string | null | undefined): string =>
            formatQuantity(answer.reduce((sum, row) => sum + quantityOf(of(row) ?? '0'), BigInt(0)));
        return {
            item: { id: item.id, sku: item.sku, itemLabel: item.itemLabel, unitCode: item.unit.unitCode, tracking: item.stockRule?.tracking ?? 'NONE', expiryTracked: item.stockRule?.expiryTracked ?? false },
            warehouses: answer,
            /** Over the warehouses listed. A frozen one is on hand and promises nothing, so it is in no `available`. */
            totals: {
                onHand: total((r) => r.figures?.onHand), reserved: total((r) => r.figures?.reserved),
                available: total((r) => (r.label === 'LIVE' ? r.figures?.available : null)), inTransit: total((r) => r.inTransit),
            },
        };
    });
}

/** Where stock lies: one row per bin, item, lot and serial number of the warehouses ERP keeps. */
export async function listErpStockBalances(ctx: RequestContext, query: { warehouseId?: string; binId?: string; itemId?: string } & PageQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockBalance', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const warehouses = new Map((await warehousesWithWriter(db, ctx, query.warehouseId)).map((w) => [w.id, w]));
        const asOf = new Date();
        const kept = [...warehouses.values()].filter((w) => w.label !== 'EXTERNAL').map((w) => w.id);
        const rows = await db.erpStockBalance.findMany({
            where: {
                tenantId: ctx.tenantId, warehouseId: { in: kept }, onHand: { gt: 0 },
                ...(query.binId ? { binId: query.binId } : {}), ...(query.itemId ? { itemId: query.itemId } : {}),
            },
            orderBy: [{ warehouseId: 'asc' }, { itemId: 'asc' }, { balanceKey: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: {
                id: true, warehouseId: true, binId: true, itemId: true, onHand: true, reserved: true, lastMovementAt: true,
                bin: { select: { binCode: true, binUse: true } }, item: { select: { sku: true, unit: { select: { unitCode: true } } } },
                lot: { select: { lotCode: true, expiryDay: true } }, serial: { select: { serialCode: true } },
            },
        });
        const today = stockDayOf(asOf);
        const items = rows.slice(0, take).map((r) => {
            const warehouse = warehouses.get(r.warehouseId);
            const expiryDay = r.lot?.expiryDay ? dateAsDay(r.lot.expiryDay) : null;
            return {
                id: r.id, warehouseId: r.warehouseId, warehouseCode: warehouse?.warehouseCode ?? '', label: warehouse?.label ?? 'EXTERNAL',
                confirmedAt: warehouse?.label === 'FROZEN' ? (warehouse.frozenAt?.toISOString() ?? null) : null,
                binId: r.binId, binCode: r.bin.binCode, binUse: r.bin.binUse, itemId: r.itemId, itemSku: r.item.sku, unitCode: r.item.unit.unitCode,
                lotCode: r.lot?.lotCode ?? null, expiryDay, expired: expiryDay !== null && expiryDay < today, serialCode: r.serial?.serialCode ?? null,
                onHand: formatQuantity(quantityOf(r.onHand)), reserved: formatQuantity(quantityOf(r.reserved)), lastMovementAt: r.lastMovementAt.toISOString(),
            };
        });
        return { asOf: asOf.toISOString(), items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** What is still held, oldest first; `sourceId` reads what one order holds. */
export async function listErpStockReservations(ctx: RequestContext, query: { warehouseId?: string; itemId?: string; sourceId?: string } & PageQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockReservation', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const open = await db.$queryRawUnsafe<{ id: string }[]>(
            `SELECT r."id" FROM "ErpStockReservation" r
              WHERE r."tenantId" = $1 AND r."quantity" > r."consumed" + r."released"
                AND ($2::text IS NULL OR r."warehouseId" = $2) AND ($3::text IS NULL OR r."itemId" = $3)
                AND ($5::text IS NULL OR r."sourceId" = $5)
                AND ($4::text IS NULL OR (r."createdAt", r."id") >
                     (SELECT c."createdAt", c."id" FROM "ErpStockReservation" c WHERE c."tenantId" = $1 AND c."id" = $4))
              ORDER BY r."createdAt", r."id" LIMIT ${take + 1}`,
            ctx.tenantId, query.warehouseId ?? null, query.itemId ?? null, query.cursor ?? null, query.sourceId ?? null,
        );
        const rows = await db.erpStockReservation.findMany({
            where: { tenantId: ctx.tenantId, id: { in: open.slice(0, take).map((r) => r.id) } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: {
                id: true, sourceKind: true, sourceId: true, sourceLineId: true, orderReference: true, warehouseId: true, binId: true, itemId: true,
                quantity: true, consumed: true, released: true, createdByUserId: true, createdAt: true, movementLineId: true,
            },
        });
        const lines = await db.erpStockMovementLine.findMany({
            where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.movementLineId) } },
            select: { id: true, itemSku: true, binCode: true, lotCode: true, serialCode: true }, take: take + 1,
        });
        const byLine = new Map(lines.map((l) => [l.id, l]));
        const items = rows.map(({ movementLineId, quantity, consumed, released, ...r }) => {
            const line = byLine.get(movementLineId);
            return {
                ...r, itemSku: line?.itemSku ?? '', binCode: line?.binCode ?? '', lotCode: line?.lotCode ?? null, serialCode: line?.serialCode ?? null,
                quantity: formatQuantity(quantityOf(quantity)), consumed: formatQuantity(quantityOf(consumed)), released: formatQuantity(quantityOf(released)),
                open: formatQuantity(quantityOf(quantity) - quantityOf(consumed) - quantityOf(released)),
            };
        });
        return { items, nextCursor: open.length > take ? open[take - 1].id : null };
    });
}

/** Movements, newest first, without their lines. */
export async function listErpStockMovements(
    ctx: RequestContext, query: { warehouseId?: string; itemId?: string; kind?: StockMovementKind; sourceId?: string } & PageQuery = {},
) {
    await assertErpInventory(ctx, 'view', 'ErpStockMovement', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpStockMovement.findMany({
            where: {
                tenantId: ctx.tenantId, ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}), ...(query.kind ? { kind: query.kind } : {}),
                ...(query.sourceId ? { sourceId: query.sourceId } : {}), ...(query.itemId ? { lines: { some: { itemId: query.itemId } } } : {}),
            },
            orderBy: { movementNumber: 'desc' },
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: {
                id: true, movementNumber: true, kind: true, warehouseId: true, warehouseCode: true, occurredAt: true, recordedAt: true, sourceKind: true,
                sourceId: true, orderReference: true, documentRef: true, reversesMovementId: true, lineCount: true, createdByUserId: true, approvedByUserId: true,
            },
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

export async function getErpStockMovement(ctx: RequestContext, movementId: string): Promise<StockMovementView & { reversedByMovementId: string | null }> {
    await assertErpInventory(ctx, 'view', 'ErpStockMovement', movementId);
    return runInTenantContext(ctx, async (db) => {
        const row = isErpRecordId(movementId) ? await readStockMovementInTx(db, ctx, { id: movementId }) : null;
        if (!row) throw notFound('Stock movement not found.');
        const undone = await db.erpStockMovement.findFirst({ where: { tenantId: ctx.tenantId, reversesMovementId: row.id }, select: { id: true } });
        return { ...stockMovementView(row), reversedByMovementId: undone?.id ?? null };
    });
}

/** A warehouse's journal, line by line, newest first: what a person checks a count against. */
export async function getErpWarehouseJournal(ctx: RequestContext, warehouseId: string, query: { itemId?: string } & PageQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        await warehousesWithWriter(db, ctx, warehouseId);
        const rows = await db.erpStockMovementLine.findMany({
            where: { tenantId: ctx.tenantId, warehouseId, ...(query.itemId ? { itemId: query.itemId } : {}) },
            orderBy: [{ movement: { movementNumber: 'desc' } }, { lineNo: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: {
                id: true, lineNo: true, kind: true, itemId: true, itemSku: true, binCode: true, lotCode: true, serialCode: true, onHandDelta: true,
                reservedDelta: true, quantityText: true, unitCode: true,
                movement: { select: { id: true, movementNumber: true, occurredAt: true, recordedAt: true, sourceKind: true, orderReference: true, documentRef: true, createdByUserId: true, approvedByUserId: true } },
            },
        });
        const items = rows.slice(0, take).map(({ onHandDelta, reservedDelta, ...r }) => ({
            ...r, onHandDelta: formatQuantity(quantityOf(onHandDelta)), reservedDelta: formatQuantity(quantityOf(reservedDelta)),
        }));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/**
 * Whether every balance of a warehouse is the sum of its journal lines, and
 * what is held is the sum of its open reservations. One statement, so it is
 * one moment's answer. `EMPTY` is its own answer: nothing to reconcile is not
 * a reconciled warehouse.
 */
export async function reconcileWarehouse(ctx: RequestContext, warehouseId: string) {
    await assertErpInventory(ctx, 'view', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    return runInTenantContext(ctx, async (db) => {
        await warehousesWithWriter(db, ctx, warehouseId);
        return reconcileWarehouseInTx(db, ctx, warehouseId);
    });
}

/** The same, inside the caller's transaction: what an unfreeze asks. */
export async function reconcileWarehouseInTx(db: PrismaTx, ctx: RequestContext, warehouseId: string) {
    const asOf = new Date();
    const rows = await db.$queryRawUnsafe<
        {
            balanceKey: string | null; places: number; different: number; journalOnHand: string; balanceOnHand: string;
            journalReserved: string; balanceReserved: string; openReservations: string;
        }[]
    >(
        `WITH j AS (SELECT "balanceKey", sum("onHandDelta") AS on_hand, sum("reservedDelta") AS held
                      FROM "ErpStockMovementLine" WHERE "tenantId" = $1 AND "warehouseId" = $2 GROUP BY 1),
              r AS (SELECT "balanceKey", sum("quantity" - "consumed" - "released") AS held
                      FROM "ErpStockReservation" WHERE "tenantId" = $1 AND "warehouseId" = $2 GROUP BY 1),
              b AS (SELECT "balanceKey", "onHand" AS on_hand, "reserved" AS held
                      FROM "ErpStockBalance" WHERE "tenantId" = $1 AND "warehouseId" = $2),
              k AS (SELECT "balanceKey", coalesce(j.on_hand, 0) AS jo, coalesce(b.on_hand, 0) AS bo, coalesce(j.held, 0) AS jr,
                           coalesce(b.held, 0) AS br, coalesce(r.held, 0) AS rr
                      FROM j FULL JOIN b USING ("balanceKey") FULL JOIN r USING ("balanceKey")),
              d AS (SELECT * FROM k WHERE jo <> bo OR jr <> br OR rr <> br ORDER BY "balanceKey" LIMIT ${DIFFERENCES_MAX}),
              n AS (SELECT count(*)::int AS places, (count(*) FILTER (WHERE jo <> bo OR jr <> br OR rr <> br))::int AS different FROM k)
         SELECT d."balanceKey", n.places, n.different, d.jo::text AS "journalOnHand", d.bo::text AS "balanceOnHand",
                d.jr::text AS "journalReserved", d.br::text AS "balanceReserved", d.rr::text AS "openReservations"
           FROM n LEFT JOIN d ON true ORDER BY d."balanceKey"`,
        ctx.tenantId, warehouseId,
    );
    const places = rows[0]?.places ?? 0;
    const different = rows[0]?.different ?? 0;
    const state = places === 0 ? ('EMPTY' as const) : different === 0 ? ('RECONCILED' as const) : ('DIFFERENT' as const);
    return {
        warehouseId, asOf: asOf.toISOString(), state, places, different,
        differences: rows.flatMap(({ balanceKey, places: _p, different: _d, ...figures }) => {
            if (balanceKey === null) return [];
            const [, binId, itemId, lotId, serialId] = balanceKey.split(':');
            return [{
                binId, itemId, lotId: lotId === '-' ? null : lotId, serialId: serialId === '-' ? null : serialId,
                journalOnHand: quantityText(figures.journalOnHand), balanceOnHand: quantityText(figures.balanceOnHand),
                journalReserved: quantityText(figures.journalReserved), balanceReserved: quantityText(figures.balanceReserved),
                openReservations: quantityText(figures.openReservations),
            }];
        }),
    };
}
