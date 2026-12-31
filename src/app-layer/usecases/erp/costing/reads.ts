/**
 * Reading what stock is worth (Inflect Business P26.1), all under
 * `erp_accounting.view`: values are the accountant's, and somebody who only
 * handles goods sees quantities elsewhere and no cost here.
 *
 * Every figure is read from the value entries and the pools they keep, never
 * worked out again from prices. Quantities are decimal text; sums over many
 * records are whole cents as text, because they may pass what a number holds.
 *
 * @module usecases/erp/costing/reads
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { ErpAdjustmentTarget, ErpCostHoldCode, ErpCostMethod, ErpValueEffect } from '@/lib/erp/costing/contract';
import { ERP_COST_HOLD_CODES, ERP_STATED_HOLD_CODES, ERP_VALUE_EFFECTS } from '@/lib/erp/costing/contract';
import { ERP_STOCK_COSTING_ACTIVE } from '@/lib/erp/costing-brake';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { salesOrderLabel } from '@/lib/erp/sales-orders';
import { assertErp, erpPageSize, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { adjustmentSelect, adjustmentView } from './adjustments';
import { accountTotalsOf } from './batches';
import { stockWaitsInTx } from './month-stock';
import { BOOK_ROWS_MAX, readWhole } from './stored-reads';
import { COSTING_CURRENCY, readCostingBook } from './support';

const ZERO = BigInt(0);
/** Layers one value names; the count is whole. */
const LAYERS_MAX = 200;
/** Later than any booking, so that nothing is left out. */
const ALWAYS = '9999-12-31';

interface PageQuery { cursor?: string; pageSize?: number }
/** A page of numbered records, the newest first. */
interface NumberedQuery { beforeNo?: number; pageSize?: number }

const like = (raw: string | undefined): string | null => (raw?.trim() ? `%${raw.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null);
const quantityText = (value: Prisma.Decimal | string): string => formatQuantity(quantityOf(value));

function pageCursor(cursor: string | undefined): string {
    if (cursor !== undefined && !isErpRecordId(cursor)) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    return cursor ?? '';
}
function numberedPage(query: NumberedQuery): { before: number; take: number } {
    const before = query.beforeNo ?? 2_147_483_647;
    if (!Number.isSafeInteger(before) || before < 1 || before > 2_147_483_647) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'beforeNo' });
    return { before, take: erpPageSize(query.pageSize) };
}
function warehouseAsked(id: string | undefined): string | null {
    if (id !== undefined && !isErpRecordId(id)) throw notFound('Warehouse not found.');
    return id ?? null;
}

// ─── Where the valuation stands ───────────────────────────────────────────

/** How far the company's stock is valued and posted, and what waits for a person. */
export async function getErpStockCostingStatus(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        const book = await readCostingBook(db, ctx, bookId);
        const warehouses = await db.erpWarehouseBook.count({ where: { tenantId, bookId: book.id } });
        const policies = await db.erpCostPolicy.count({ where: { tenantId, bookId: book.id, policyStatus: 'APPROVED' } });
        const state = await db.erpCostingState.findFirst({ where: { tenantId, bookId: book.id }, select: { throughMovementNumber: true, lastEntryNo: true, lastBatchNo: true } });
        const waits = await stockWaitsInTx(db, tenantId, book.id, ALWAYS);
        const [sums] = await db.$queryRawUnsafe<{ stock: string; received: string; transit: string }[]>(
            `SELECT COALESCE(SUM(l."amountMinor") FILTER (WHERE l."accountRole" = 'INVENTORY'), 0)::text AS "stock", COALESCE(-SUM(l."amountMinor") FILTER (WHERE l."accountRole" = 'RECEIVED'), 0)::text AS "received",
                    COALESCE(SUM(l."amountMinor") FILTER (WHERE l."accountRole" = 'TRANSIT'), 0)::text AS "transit"
               FROM "ErpValueEntryLine" l JOIN "ErpValueEntry" e ON e."tenantId" = l."tenantId" AND e."id" = l."entryId"
              WHERE l."tenantId" = $1 AND e."bookId" = $2`,
            tenantId, book.id,
        );
        const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
        return {
            bookId: book.id, currency: COSTING_CURRENCY, warehouses, policiesApproved: policies, ready: warehouses > 0 && policies > 0, paused: !ERP_STOCK_COSTING_ACTIVE,
            throughMovementNumber: state?.throughMovementNumber ?? null, lastEntryNo: state?.lastEntryNo ?? 0, lastBatchNo: state?.lastBatchNo ?? 0,
            stockMinor: sums.stock, onTheWayMinor: sums.transit, notBilledMinor: sums.received,
            waiting: {
                movements: waits.unread.count, days: waits.unposted.count, draftJournals: waits.draftJournals, undecided: waits.undecided.count, billsDue: waits.billsDue.count,
                holds: waits.heldByCode.map(([code, count]) => ({ code, count })),
            },
            can: { run: manages && ERP_STOCK_COSTING_ACTIVE && warehouses > 0 && policies > 0, manage: manages, approve: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') },
        };
    });
}

// ─── What the stock is worth ──────────────────────────────────────────────

/** The unit cost a value comes to, to six places. For reading; nothing is booked from it. */
export function averageUnitCost(valueMinor: number | bigint, quantity: bigint): string | null {
    if (quantity <= ZERO) return null;
    // Cents to millionths of a euro, and the quantity's own six places.
    const scaled = BigInt(valueMinor) * BigInt(10_000) * BigInt(1_000_000);
    const whole = (scaled * BigInt(2) + quantity) / (quantity * BigInt(2));
    return `${whole / BigInt(1_000_000)}.${(whole % BigInt(1_000_000)).toString().padStart(6, '0')}`;
}

const poolSelect = {
    id: true, bookId: true, warehouseId: true, itemId: true, policyId: true, costMethod: true, quantity: true, valueMinor: true, writtenDownMinor: true, lastEntryNo: true, lastEntryDay: true, layerCount: true,
} as const satisfies Prisma.ErpValuePoolSelect;
type PoolRow = Prisma.ErpValuePoolGetPayload<{ select: typeof poolSelect }>;

export interface ErpStockValueQuery extends PageQuery {
    warehouseId?: string;
    q?: string;
    costMethod?: ErpCostMethod;
    /** Items whose stock ran out too. */
    includeEmpty?: boolean;
}

function poolView(p: PoolRow, warehouseCode: string, item: ItemLabel | undefined) {
    return {
        id: p.id, bookId: p.bookId, warehouseId: p.warehouseId, warehouseCode, itemId: p.itemId, sku: item?.sku ?? '', itemLabel: item?.itemLabel ?? '', unitCode: item?.unitCode ?? '',
        costMethod: p.costMethod as ErpCostMethod, quantity: quantityText(p.quantity), valueMinor: p.valueMinor, writtenDownMinor: p.writtenDownMinor,
        unitCost: averageUnitCost(p.valueMinor, quantityOf(p.quantity)), lastEntryNo: p.lastEntryNo, lastEntryDay: p.lastEntryDay ? dateAsDay(p.lastEntryDay) : null,
    };
}

/** What each item in each warehouse is worth now, and the totals by warehouse and account. */
export async function listErpStockValues(ctx: RequestContext, bookId: string, query: ErpStockValueQuery = {}) {
    await assertErp(ctx, 'view', 'ErpValuePool', bookId);
    const warehouseId = warehouseAsked(query.warehouseId);
    const [search, after, take] = [like(query.q), pageCursor(query.cursor), erpPageSize(query.pageSize)];
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const from = `FROM "ErpValuePool" p JOIN "ErpItem" i ON i."tenantId" = p."tenantId" AND i."id" = p."itemId" JOIN "ErpWarehouseBook" w ON w."tenantId" = p."tenantId" AND w."warehouseId" = p."warehouseId"
              WHERE p."tenantId" = $1 AND p."bookId" = $2 AND ($3::text IS NULL OR p."warehouseId" = $3) AND ($4::text IS NULL OR i."sku" ILIKE $4 OR i."itemLabel" ILIKE $4)
                AND ($5::text IS NULL OR p."costMethod" = $5) AND ($6::boolean OR p."quantity" <> 0 OR p."valueMinor" <> 0)`;
        const asked = [tenantId, bookId, warehouseId, search, query.costMethod ?? null, query.includeEmpty === true];
        const ids = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT p."id" ${from} AND p."id" > $7 ORDER BY p."id" LIMIT $8`, ...asked, after, take + 1);
        const [found] = await db.$queryRawUnsafe<{ count: number; valueMinor: string; writtenDownMinor: string }[]>(
            `SELECT COUNT(*)::int AS "count", COALESCE(SUM(p."valueMinor"), 0)::text AS "valueMinor", COALESCE(SUM(p."writtenDownMinor"), 0)::text AS "writtenDownMinor" ${from}`, ...asked,
        );
        const totals = await db.$queryRawUnsafe<{ warehouseId: string; warehouseCode: string; accountCode: string; items: number; valueMinor: string }[]>(
            `SELECT p."warehouseId", w."warehouseCode", c."inventoryAccount" AS "accountCode", COUNT(*) FILTER (WHERE p."quantity" <> 0)::int AS "items", SUM(p."valueMinor")::text AS "valueMinor"
               FROM "ErpValuePool" p JOIN "ErpWarehouseBook" w ON w."tenantId" = p."tenantId" AND w."warehouseId" = p."warehouseId" JOIN "ErpCostPolicy" c ON c."tenantId" = p."tenantId" AND c."id" = p."policyId"
              WHERE p."tenantId" = $1 AND p."bookId" = $2 AND ($3::text IS NULL OR p."warehouseId" = $3) GROUP BY 1, 2, 3 ORDER BY 2, 3 LIMIT 1000`,
            tenantId, bookId, warehouseId,
        );
        const page = ids.slice(0, take).map((r) => r.id);
        const rows = await db.erpValuePool.findMany({ where: { tenantId, id: { in: page } }, select: poolSelect, orderBy: { id: 'asc' }, take });
        const items = await itemLabels(db, tenantId, rows.map((r) => r.itemId));
        const codes = await warehouseCodes(db, tenantId, bookId);
        return {
            currency: COSTING_CURRENCY, items: rows.map((r) => poolView(r, codes.get(r.warehouseId) ?? '', items.get(r.itemId))), nextCursor: ids.length > take ? page[page.length - 1] : null,
            /** Over everything the filters admit, not the page. */
            found: { count: found.count, valueMinor: found.valueMinor, writtenDownMinor: found.writtenDownMinor }, totals,
        };
    });
}

/** One item in one warehouse: its value, how it is kept, and the arrivals still in it. */
export async function getErpStockValue(ctx: RequestContext, bookId: string, poolId: string) {
    await assertErp(ctx, 'view', 'ErpValuePool', poolId);
    if (!isErpRecordId(poolId)) throw notFound('Stock value not found.');
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        const row = await db.erpValuePool.findFirst({ where: { tenantId, bookId, id: poolId }, select: poolSelect });
        if (!row) throw notFound('Stock value not found.');
        const items = await itemLabels(db, tenantId, [row.itemId]);
        const codes = await warehouseCodes(db, tenantId, bookId);
        const policy = await db.erpCostPolicy.findFirst({
            where: { tenantId, id: row.policyId }, select: { id: true, revision: true, effectiveFrom: true, inventoryAccount: true, costOfSalesAccount: true, receivedAccount: true, writeDownAccount: true },
        });
        const layerWhere = { tenantId, poolId: row.id, OR: [{ quantity: { not: 0 } }, { valueMinor: { not: 0 } }] };
        const layers = await db.erpCostLayer.findMany({
            where: layerWhere, select: { id: true, layerNo: true, acquiredDay: true, quantity: true, valueMinor: true, purchaseOrderLineId: true }, orderBy: [{ acquiredDay: 'asc' }, { layerNo: 'asc' }], take: LAYERS_MAX,
        });
        const orders = await orderLineLabels(db, tenantId, layers.map((l) => l.purchaseOrderLineId));
        return {
            ...poolView(row, codes.get(row.warehouseId) ?? '', items.get(row.itemId)), currency: COSTING_CURRENCY,
            policy: policy && { ...policy, effectiveFrom: dateAsDay(policy.effectiveFrom) },
            layerCount: await db.erpCostLayer.count({ where: layerWhere }),
            layers: layers.map((l) => ({
                id: l.id, layerNo: l.layerNo, acquiredDay: dateAsDay(l.acquiredDay), quantity: quantityText(l.quantity), valueMinor: l.valueMinor, unitCost: averageUnitCost(l.valueMinor, quantityOf(l.quantity)),
                purchaseOrder: l.purchaseOrderLineId ? (orders.get(l.purchaseOrderLineId) ?? null) : null,
            })),
        };
    });
}

// ─── The entries, and the journals that carry them ────────────────────────

export interface ErpValueEntryQuery extends NumberedQuery { poolId?: string; warehouseId?: string; effect?: ErpValueEffect; batchId?: string }

/** Every change of value, the newest first, with the record that caused it and where it was posted. */
export async function listErpValueEntries(ctx: RequestContext, bookId: string, query: ErpValueEntryQuery = {}) {
    await assertErp(ctx, 'view', 'ErpValueEntry', bookId);
    const { before, take } = numberedPage(query);
    const warehouseId = warehouseAsked(query.warehouseId);
    if (query.effect !== undefined && !(ERP_VALUE_EFFECTS as readonly string[]).includes(query.effect)) throw badRequest('Choose one of the kinds listed.', { reason: 'ERP_FIELD_INVALID', field: 'effect' });
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const rows = await db.erpValueEntry.findMany({
            where: {
                tenantId, bookId, entryNo: { lt: before }, ...(query.poolId ? { poolId: query.poolId } : {}), ...(warehouseId ? { warehouseId } : {}), ...(query.effect ? { effect: query.effect } : {}),
                ...(query.batchId ? { batchId: query.batchId } : {}),
            },
            select: {
                id: true, entryNo: true, poolId: true, warehouseId: true, itemId: true, effect: true, quantityDelta: true, valueDeltaMinor: true, quantityAfter: true, valueAfterMinor: true, entryDay: true, occurredDay: true,
                late: true, movementNumber: true, movementLineId: true, undoesEntryId: true, purchaseOrderLineId: true, salesOrderLineId: true, adjustmentLineId: true, batchId: true,
                lines: { select: { accountRole: true, accountCode: true, amountMinor: true }, orderBy: { lineNo: 'asc' } },
            },
            orderBy: { entryNo: 'desc' }, take: take + 1,
        });
        const page = rows.slice(0, take);
        const items = await itemLabels(db, tenantId, page.map((r) => r.itemId));
        const codes = await warehouseCodes(db, tenantId, bookId);
        const purchases = await orderLineLabels(db, tenantId, page.map((r) => r.purchaseOrderLineId));
        const sales = await saleLineLabels(db, tenantId, page.map((r) => r.salesOrderLineId));
        const journals = await batchJournals(db, tenantId, page.map((r) => r.batchId));
        const movements = await movementIds(db, tenantId, page.map((r) => r.movementLineId));
        const adjustments = await adjustmentsOfLines(db, tenantId, page.map((r) => r.adjustmentLineId));
        return {
            currency: COSTING_CURRENCY,
            items: page.map((r) => {
                const item = items.get(r.itemId);
                return {
                    id: r.id, entryNo: r.entryNo, poolId: r.poolId, effect: r.effect as ErpValueEffect, warehouseId: r.warehouseId, warehouseCode: codes.get(r.warehouseId) ?? '', itemId: r.itemId, sku: item?.sku ?? '',
                    itemLabel: item?.itemLabel ?? '', unitCode: item?.unitCode ?? '', quantityDelta: quantityText(r.quantityDelta), valueDeltaMinor: r.valueDeltaMinor, quantityAfter: quantityText(r.quantityAfter),
                    valueAfterMinor: r.valueAfterMinor, entryDay: dateAsDay(r.entryDay), occurredDay: dateAsDay(r.occurredDay), late: r.late, lines: r.lines,
                    movement: r.movementLineId ? { id: movements.get(r.movementLineId) ?? null, number: r.movementNumber } : null,
                    purchaseOrder: r.purchaseOrderLineId ? (purchases.get(r.purchaseOrderLineId) ?? null) : null, salesOrder: r.salesOrderLineId ? (sales.get(r.salesOrderLineId) ?? null) : null,
                    adjustment: r.adjustmentLineId ? (adjustments.get(r.adjustmentLineId) ?? null) : null,
                    journal: r.batchId ? (journals.get(r.batchId) ?? null) : null,
                };
            }),
            nextBefore: rows.length > take ? page[page.length - 1].entryNo : null,
        };
    });
}

/** The daily journals of stock value, the newest first. */
export async function listErpValueBatches(ctx: RequestContext, bookId: string, query: NumberedQuery = {}) {
    await assertErp(ctx, 'view', 'ErpValueBatch', bookId);
    const { before, take } = numberedPage(query);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const rows = await db.erpValueBatch.findMany({
            where: { tenantId, bookId, batchNo: { lt: before } }, orderBy: { batchNo: 'desc' }, take: take + 1,
            select: { id: true, batchNo: true, entryDay: true, entryCount: true, fromEntryNo: true, toEntryNo: true, totalsJson: true, batchStatus: true, journalId: true, postedAt: true },
        });
        const page = rows.slice(0, take);
        const journals = await batchJournals(db, tenantId, page.map((r) => r.id));
        return {
            currency: COSTING_CURRENCY,
            items: page.map(({ journalId: _journal, totalsJson, ...r }) => ({
                ...r, entryDay: dateAsDay(r.entryDay), totals: accountTotalsOf(totalsJson), journal: journals.get(r.id) ?? null,
            })),
            nextBefore: rows.length > take ? page[page.length - 1].batchNo : null,
        };
    });
}

// ─── What waits for a cost ────────────────────────────────────────────────

/** Goods with no value yet, the oldest first. The ones a person can state a cost for say so. */
export async function listErpCostHolds(ctx: RequestContext, bookId: string, query: { holdCode?: ErpCostHoldCode; warehouseId?: string } & PageQuery = {}) {
    await assertErp(ctx, 'view', 'ErpCostHold', bookId);
    const warehouseId = warehouseAsked(query.warehouseId);
    if (query.holdCode !== undefined && !(ERP_COST_HOLD_CODES as readonly string[]).includes(query.holdCode)) throw badRequest('Choose one of the kinds listed.', { reason: 'ERP_FIELD_INVALID', field: 'holdCode' });
    const at = query.cursor === undefined ? null : query.cursor.split(':');
    if (at && (at.length !== 3 || !/^\d{1,10}$/.test(at[0]) || !/^\d{1,10}$/.test(at[1]) || !isErpRecordId(at[2]))) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const rows = await db.$queryRawUnsafe<{
            id: string; warehouseId: string; warehouseCode: string; itemId: string; sku: string; itemLabel: string; unitCode: string; movementId: string | null; movementNumber: number; lineNo: number; quantity: string;
            occurredDay: string; holdCode: ErpCostHoldCode; statedLineId: string | null; adjustmentId: string | null; adjustmentNo: number | null; currency: string | null; unitPrice: string | null;
        }[]>(
            `SELECT h."id", h."warehouseId", w."warehouseCode", h."itemId", i."sku", i."itemLabel", u."unitCode", ml."movementId", h."movementNumber", h."lineNo", h."quantity"::text, to_char(h."occurredDay", 'YYYY-MM-DD') AS "occurredDay",
                    h."holdCode", h."statedLineId", a."id" AS "adjustmentId", a."adjustmentNo", o."currency", CASE WHEN o."id" IS NULL THEN NULL ELSE ol."unitPrice" END AS "unitPrice"
               FROM "ErpCostHold" h JOIN "ErpWarehouseBook" w ON w."tenantId" = h."tenantId" AND w."warehouseId" = h."warehouseId" JOIN "ErpItem" i ON i."tenantId" = h."tenantId" AND i."id" = h."itemId"
               JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId" LEFT JOIN "ErpStockMovementLine" ml ON ml."tenantId" = h."tenantId" AND ml."id" = h."movementLineId"
               LEFT JOIN "ErpPurchaseOrderLine" ol ON h."holdCode" = 'OTHER_CURRENCY' AND ol."tenantId" = h."tenantId" AND ol."id" = ml."sourceLineId" LEFT JOIN "ErpPurchaseOrder" o ON o."tenantId" = ol."tenantId" AND o."id" = ol."orderId"
               LEFT JOIN LATERAL (SELECT x."id", x."adjustmentNo" FROM "ErpCostAdjustmentLine" al JOIN "ErpCostAdjustment" x ON x."tenantId" = al."tenantId" AND x."id" = al."adjustmentId" AND x."adjustmentStatus" = 'PREPARED'
                                   WHERE al."tenantId" = h."tenantId" AND al."targetId" = h."id" ORDER BY x."adjustmentNo" LIMIT 1) a ON true
              WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND ($3::text IS NULL OR h."warehouseId" = $3) AND ($4::text IS NULL OR h."holdCode" = $4)
                AND (h."movementNumber", h."lineNo", h."id") > ($5::int, $6::int, $7::text)
              ORDER BY h."movementNumber", h."lineNo", h."id" LIMIT $8`,
            tenantId, bookId, warehouseId, query.holdCode ?? null, at ? Number(at[0]) : -1, at ? Number(at[1]) : -1, at ? at[2] : '', take + 1,
        );
        const page = rows.slice(0, take);
        const last = page[page.length - 1];
        return {
            items: page.map(({ statedLineId, adjustmentId, adjustmentNo, currency, unitPrice, ...r }) => ({
                ...r, quantity: quantityText(r.quantity),
                /** What the order says it costs, where that is another currency. */
                orderPrice: currency === null || unitPrice === null ? null : { currency, unitPrice },
                /** Stated and approved; the next run values it. */
                stated: statedLineId !== null,
                /** Stated, and waiting for a second person. */
                proposed: adjustmentId === null ? null : { id: adjustmentId, number: adjustmentNo as number },
                canState: statedLineId === null && adjustmentId === null && (ERP_STATED_HOLD_CODES as readonly string[]).includes(r.holdCode) && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage'),
            })),
            nextCursor: rows.length > take ? `${last.movementNumber}:${last.lineNo}:${last.id}` : null,
        };
    });
}

// ─── Costs and changes a person stated ────────────────────────────────────

export async function listErpCostAdjustments(ctx: RequestContext, bookId: string, query: { status?: 'PREPARED' | 'APPROVED' | 'REJECTED' } & NumberedQuery = {}) {
    await assertErp(ctx, 'view', 'ErpCostAdjustment', bookId);
    const { before, take } = numberedPage(query);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const rows = await db.erpCostAdjustment.findMany({
            where: { tenantId, bookId, adjustmentNo: { lt: before }, ...(query.status ? { adjustmentStatus: query.status } : {}) }, select: adjustmentSelect, orderBy: { adjustmentNo: 'desc' }, take: take + 1,
        });
        const page = rows.slice(0, take);
        return { currency: COSTING_CURRENCY, items: page.map((r) => adjustmentView(r, ctx)), nextBefore: rows.length > take ? page[page.length - 1].adjustmentNo : null };
    });
}

/** One of them with what each line is about, a page of lines at a time. */
export async function getErpCostAdjustment(ctx: RequestContext, adjustmentId: string, query: { afterLine?: number; pageSize?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpCostAdjustment', adjustmentId);
    if (!isErpRecordId(adjustmentId)) throw notFound('Cost record not found.');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        const row = await db.erpCostAdjustment.findFirst({ where: { tenantId, id: adjustmentId }, select: adjustmentSelect });
        if (!row) throw notFound('Cost record not found.');
        const lines = await db.erpCostAdjustmentLine.findMany({
            where: { tenantId, adjustmentId: row.id, lineNo: { gt: query.afterLine ?? 0 } }, select: { id: true, lineNo: true, targetKind: true, targetId: true, amountMinor: true }, orderBy: { lineNo: 'asc' }, take: take + 1,
        });
        const page = lines.slice(0, take);
        const labels = await targetLabels(db, tenantId, page);
        return {
            ...adjustmentView(row, ctx), currency: COSTING_CURRENCY, lineCount: await db.erpCostAdjustmentLine.count({ where: { tenantId, adjustmentId: row.id } }),
            lines: page.map((l) => ({ ...l, targetKind: l.targetKind as ErpAdjustmentTarget, about: labels.get(l.targetId) ?? null })),
            nextLine: lines.length > take ? page[page.length - 1].lineNo : null,
        };
    });
}

/** Valued receipts a late cost may be shared over, the newest first. */
export async function listErpCostedReceipts(ctx: RequestContext, bookId: string, query: { warehouseId?: string; q?: string } & NumberedQuery = {}) {
    await assertErp(ctx, 'view', 'ErpValueEntry', bookId);
    const { before, take } = numberedPage(query);
    const warehouseId = warehouseAsked(query.warehouseId);
    return runInTenantContext(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const rows = await db.$queryRawUnsafe<{
            movementLineId: string; entryNo: number; movementNumber: number; warehouseCode: string; itemId: string; sku: string; itemLabel: string; unitCode: string; quantity: string; valueMinor: number; occurredDay: string;
            orderId: string | null; orderNumber: number | null; orderLineNo: number | null;
        }[]>(
            `SELECT e."movementLineId", e."entryNo", e."movementNumber", w."warehouseCode", e."itemId", i."sku", i."itemLabel", u."unitCode", e."quantityDelta"::text AS "quantity", e."valueDeltaMinor" AS "valueMinor",
                    to_char(e."occurredDay", 'YYYY-MM-DD') AS "occurredDay", o."id" AS "orderId", o."orderNumber", ol."lineNo" AS "orderLineNo"
               FROM "ErpValueEntry" e JOIN "ErpItem" i ON i."tenantId" = e."tenantId" AND i."id" = e."itemId" JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
               JOIN "ErpWarehouseBook" w ON w."tenantId" = e."tenantId" AND w."warehouseId" = e."warehouseId"
               LEFT JOIN "ErpPurchaseOrderLine" ol ON ol."tenantId" = e."tenantId" AND ol."id" = e."purchaseOrderLineId" LEFT JOIN "ErpPurchaseOrder" o ON o."tenantId" = ol."tenantId" AND o."id" = ol."orderId"
              WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."effect" = 'RECEIPT' AND e."entryNo" < $3 AND ($4::text IS NULL OR e."warehouseId" = $4)
                AND ($5::text IS NULL OR i."sku" ILIKE $5 OR i."itemLabel" ILIKE $5 OR 'PO-' || lpad(o."orderNumber"::text, 4, '0') ILIKE $5)
                AND NOT EXISTS (SELECT 1 FROM "ErpValueEntry" x WHERE x."tenantId" = e."tenantId" AND x."undoesEntryId" = e."id")
              ORDER BY e."entryNo" DESC LIMIT $6`,
            tenantId, bookId, before, warehouseId, like(query.q), take + 1,
        );
        const page = rows.slice(0, take);
        return {
            currency: COSTING_CURRENCY,
            items: page.map(({ orderId, orderNumber, orderLineNo, ...r }) => ({
                ...r, quantity: quantityText(r.quantity), purchaseOrder: orderId && orderNumber !== null ? { id: orderId, code: purchaseOrderLabel(orderNumber), lineNo: orderLineNo as number } : null,
            })),
            nextBefore: rows.length > take ? page[page.length - 1].entryNo : null,
        };
    });
}

// ─── Labels, read once for a page ─────────────────────────────────────────

interface ItemLabel { sku: string; itemLabel: string; unitCode: string }
interface OrderLabel { id: string; code: string; lineNo: number }

const wanted = (ids: readonly (string | null)[]): string[] => [...new Set(ids.filter((id): id is string => id !== null))];

async function itemLabels(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<Map<string, ItemLabel>> {
    const asked = wanted(ids);
    if (asked.length === 0) return new Map();
    const rows = await db.erpItem.findMany({ where: { tenantId, id: { in: asked } }, select: { id: true, sku: true, itemLabel: true, unit: { select: { unitCode: true } } }, take: asked.length });
    return new Map(rows.map((r) => [r.id, { sku: r.sku, itemLabel: r.itemLabel, unitCode: r.unit.unitCode }]));
}

async function warehouseCodes(db: PrismaTx, tenantId: string, bookId: string): Promise<Map<string, string>> {
    const rows = readWhole(await db.erpWarehouseBook.findMany({ where: { tenantId, bookId }, select: { warehouseId: true, warehouseCode: true }, take: BOOK_ROWS_MAX + 1 }), BOOK_ROWS_MAX);
    return new Map(rows.map((r) => [r.warehouseId, r.warehouseCode]));
}

async function orderLineLabels(db: PrismaTx, tenantId: string, ids: readonly (string | null)[]): Promise<Map<string, OrderLabel>> {
    const asked = wanted(ids);
    if (asked.length === 0) return new Map();
    const rows = await db.erpPurchaseOrderLine.findMany({ where: { tenantId, id: { in: asked } }, select: { id: true, lineNo: true, order: { select: { id: true, orderNumber: true } } }, take: asked.length });
    return new Map(rows.map((r) => [r.id, { id: r.order.id, code: purchaseOrderLabel(r.order.orderNumber), lineNo: r.lineNo }]));
}

async function saleLineLabels(db: PrismaTx, tenantId: string, ids: readonly (string | null)[]): Promise<Map<string, OrderLabel>> {
    const asked = wanted(ids);
    if (asked.length === 0) return new Map();
    const rows = await db.erpSalesOrderLine.findMany({ where: { tenantId, id: { in: asked } }, select: { id: true, lineNo: true, order: { select: { id: true, orderNumber: true } } }, take: asked.length });
    return new Map(rows.map((r) => [r.id, { id: r.order.id, code: salesOrderLabel(r.order.orderNumber), lineNo: r.lineNo }]));
}

async function movementIds(db: PrismaTx, tenantId: string, lineIds: readonly (string | null)[]): Promise<Map<string, string>> {
    const asked = wanted(lineIds);
    if (asked.length === 0) return new Map();
    const rows = await db.erpStockMovementLine.findMany({ where: { tenantId, id: { in: asked } }, select: { id: true, movementId: true }, take: asked.length });
    return new Map(rows.map((r) => [r.id, r.movementId]));
}

async function adjustmentsOfLines(db: PrismaTx, tenantId: string, lineIds: readonly (string | null)[]): Promise<Map<string, { id: string; number: number }>> {
    const asked = wanted(lineIds);
    if (asked.length === 0) return new Map();
    const rows = await db.erpCostAdjustmentLine.findMany({ where: { tenantId, id: { in: asked } }, select: { id: true, adjustment: { select: { id: true, adjustmentNo: true } } }, take: asked.length });
    return new Map(rows.map((r) => [r.id, { id: r.adjustment.id, number: r.adjustment.adjustmentNo }]));
}

/** The posted journal of each batch. */
async function batchJournals(db: PrismaTx, tenantId: string, batchIds: readonly (string | null)[]): Promise<Map<string, { id: string; number: number | null }>> {
    const asked = wanted(batchIds);
    if (asked.length === 0) return new Map();
    const batches = await db.erpValueBatch.findMany({ where: { tenantId, id: { in: asked }, journalId: { not: null } }, select: { id: true, journalId: true }, take: asked.length });
    const journals = await db.erpJournal.findMany({ where: { tenantId, id: { in: wanted(batches.map((b) => b.journalId)) } }, select: { id: true, number: true }, take: asked.length });
    const numbers = new Map(journals.map((j) => [j.id, j.number]));
    return new Map(batches.map((b) => [b.id, { id: b.journalId as string, number: numbers.get(b.journalId as string) ?? null }]));
}

/** What a person reads each target as: the item and warehouse, and the movement or order it came with. */
async function targetLabels(db: PrismaTx, tenantId: string, lines: readonly { targetKind: string; targetId: string }[]) {
    const of = (kind: ErpAdjustmentTarget) => wanted(lines.filter((l) => l.targetKind === kind).map((l) => l.targetId));
    const [holds, pools, orderLines, receipts] = [of('HOLD'), of('POOL'), of('ORDER_LINE'), of('RECEIPT')];
    const places: { id: string; itemId: string; warehouseId: string | null; movementNumber: number | null; quantity: string | null }[] = [];
    if (holds.length > 0) {
        const rows = await db.erpCostHold.findMany({ where: { tenantId, id: { in: holds } }, select: { id: true, itemId: true, warehouseId: true, movementNumber: true, quantity: true }, take: holds.length });
        places.push(...rows.map((r) => ({ ...r, movementNumber: r.movementNumber || null, quantity: quantityText(r.quantity) })));
    }
    if (receipts.length > 0) {
        const rows = await db.erpValueEntry.findMany({
            where: { tenantId, movementLineId: { in: receipts }, effect: 'RECEIPT' }, take: receipts.length,
            select: { movementLineId: true, itemId: true, warehouseId: true, movementNumber: true, quantityDelta: true },
        });
        places.push(...rows.map(({ quantityDelta, movementLineId, ...r }) => ({ ...r, id: movementLineId as string, quantity: quantityText(quantityDelta) })));
    }
    if (pools.length > 0) {
        const rows = await db.erpValuePool.findMany({ where: { tenantId, id: { in: pools } }, select: { id: true, itemId: true, warehouseId: true }, take: pools.length });
        places.push(...rows.map((r) => ({ ...r, movementNumber: null, quantity: null })));
    }
    if (orderLines.length > 0) {
        const rows = await db.erpPurchaseOrderLine.findMany({ where: { tenantId, id: { in: orderLines } }, select: { id: true, itemId: true, order: { select: { warehouseId: true } } }, take: orderLines.length });
        places.push(...rows.map((r) => ({ id: r.id, itemId: r.itemId, warehouseId: r.order.warehouseId, movementNumber: null, quantity: null })));
    }
    const items = await itemLabels(db, tenantId, places.map((p) => p.itemId));
    const orders = await orderLineLabels(db, tenantId, orderLines);
    const warehouseIds = wanted(places.map((p) => p.warehouseId));
    const warehouses = await db.erpWarehouseBook.findMany({ where: { tenantId, warehouseId: { in: warehouseIds } }, select: { warehouseId: true, warehouseCode: true }, take: warehouseIds.length || 1 });
    const codes = new Map(warehouses.map((x) => [x.warehouseId, x.warehouseCode]));
    return new Map(places.map((p) => {
        const item = items.get(p.itemId);
        return [p.id, {
            itemId: p.itemId, sku: item?.sku ?? '', itemLabel: item?.itemLabel ?? '', unitCode: item?.unitCode ?? '', warehouseCode: p.warehouseId ? (codes.get(p.warehouseId) ?? '') : '',
            movementNumber: p.movementNumber, quantity: p.quantity, purchaseOrder: orders.get(p.id) ?? null,
        }];
    }));
}
