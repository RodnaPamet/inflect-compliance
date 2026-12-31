/**
 * Stock value held against the ledger and the stock journal (Inflect Business
 * P26.2), to be read by a person: each warehouse from the month's opening to
 * its closing value, the goods received and not billed apart from them, and
 * for whatever does not agree the records behind it. The close reads the same
 * figures through `close/sources/inventory.ts`; this names the parts.
 *
 * Nothing here writes, and a closed month is read as well as an open one.
 *
 * @module usecases/erp/costing/reconciliation
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { ErpValueEffect } from '@/lib/erp/costing/contract';
import { daysBetween, openSince, stockBucketOf, unexplainedQuantity } from '@/lib/erp/costing/reconciliation';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { readCloseScopeInTx } from '../close/scope';
import { assertErp, erpPageSize, isErpRecordId } from '../policy';
import { cleanPeriodCode } from '../tax-support';
import { STOCK_POSITIONS, STOCK_REFS_MAX, STOCK_UNEXPLAINED, stockAccountsInTx, stockIsLiveOn, stockWaitsInTx, type StockWait } from './month-stock';
import { BOOK_ROWS_MAX, readWhole } from './stored-reads';
import { cleanCostingDay, COSTING_CURRENCY, dayInZone, readCostingBook, runCostingTx } from './support';

const ZERO = BigInt(0);
/** Journals of other sources one account names; the count is whole. */
const JOURNALS_MAX = 50;

/** Quantities are canonical decimal text, values signed minor units as text. */
export interface StockTotal {
    readonly quantity: string;
    readonly valueMinor: string;
}

export interface StockWarehouseTotals {
    readonly warehouseId: string;
    readonly warehouseCode: string;
    readonly accountCode: string;
    readonly opening: StockTotal;
    readonly in: StockTotal;
    readonly out: StockTotal;
    /** Counts, movements undone, late costs, write-downs. */
    readonly adjustments: StockTotal;
    readonly closing: StockTotal;
}

export interface StockAccountCheck {
    readonly accountCode: string;
    readonly accountKind: 'INVENTORY' | 'RECEIVED';
    readonly ledgerMinor: string;
    readonly stockMinor: string;
    /** Of the stock value, what is on its way between warehouses. */
    readonly onTheWayMinor: string;
    /** Booked by stock and not in the ledger yet; explains that much of the difference. */
    readonly notPostedMinor: string;
    readonly differenceMinor: string;
    /** Journals on the account that stock did not post. Named only while the account differs. */
    readonly otherJournals: { readonly count: number; readonly journals: ReadonlyArray<{ readonly journalId: string; readonly number: number | null; readonly day: string; readonly amountMinor: string }> };
}

export type StockRecordKind = 'VALUED_LATER' | 'WAITING' | 'NOT_READ' | 'NOT_VALUED';

/** One record behind a difference or a late value: ids and numbers a screen can link. */
export interface StockRecordLink {
    readonly recordKind: StockRecordKind;
    /** The day it happened, and the later one it was booked on. */
    readonly occurredDay: string;
    readonly entryDay: string | null;
    readonly quantity: string;
    readonly amountMinor: string | null;
    readonly effect: ErpValueEffect | null;
    readonly entryId: string | null;
    readonly entryNo: number | null;
    readonly holdId: string | null;
    readonly holdCode: string | null;
    readonly movementId: string | null;
    readonly movementNumber: number | null;
    readonly correctionId: string | null;
    readonly correctionNumber: number | null;
    readonly adjustmentId: string | null;
    readonly adjustmentNo: number | null;
    readonly purchaseOrderId: string | null;
    readonly purchaseOrder: string | null;
    readonly billId: string | null;
}

export interface StockDifference {
    readonly warehouseId: string;
    readonly warehouseCode: string;
    readonly itemId: string;
    readonly sku: string;
    readonly unitCode: string;
    /** On hand by the stock journal, and by the value entries, at the month's end. */
    readonly journalQuantity: string;
    readonly valuedQuantity: string;
    readonly valueMinor: string;
    /** Moved in the month and valued after it. */
    readonly lateQuantity: string;
    readonly lateMinor: string;
    readonly waitingQuantity: string;
    readonly notReadQuantity: string;
    /** What nothing above explains. */
    readonly unexplainedQuantity: string;
    readonly recordCount: number;
    readonly records: readonly StockRecordLink[];
}

export interface ErpStockReconciliationInput {
    periodCode: string;
    warehouseId?: string;
    cursor?: string;
    pageSize?: number;
}

const total = (quantity: bigint, valueMinor: bigint): StockTotal => ({ quantity: formatQuantity(quantity), valueMinor: valueMinor.toString() });

/** How one month's stock value, quantities and ledger agree. */
export async function getErpStockReconciliation(ctx: RequestContext, bookId: string, input: ErpStockReconciliationInput) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const periodCode = cleanPeriodCode(input.periodCode);
    if (input.warehouseId !== undefined && !isErpRecordId(input.warehouseId)) throw notFound('Warehouse not found.');
    const after = input.cursor === undefined ? null : input.cursor.split(':');
    if (after && (after.length !== 2 || !after.every(isErpRecordId))) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    const take = erpPageSize(input.pageSize);
    return runCostingTx(ctx, async (db) => {
        const { tenantId } = ctx;
        await readCostingBook(db, ctx, bookId);
        const scope = await readCloseScopeInTx(db, tenantId, bookId, periodCode);
        const period = await db.erpFiscalPeriod.findFirst({ where: { id: scope.periodId, tenantId }, select: { status: true } });
        const startDay = dateAsDay(scope.startsOn);
        const { endDay } = scope;
        const warehouses = readWhole(await db.erpWarehouseBook.findMany({
            where: { tenantId, bookId, ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}) }, orderBy: { warehouseCode: 'asc' }, select: { warehouseId: true, warehouseCode: true, openingDay: true },
            take: BOOK_ROWS_MAX + 1,
        }), BOOK_ROWS_MAX);
        if (input.warehouseId && warehouses.length === 0) throw notFound('Warehouse not found.');
        const ids = warehouses.map((w) => w.warehouseId);
        const ledger = new Map(scope.ledger.filter((l) => l.currency === COSTING_CURRENCY).map((l) => [l.accountCode, l]));
        const inventoryLedger = [...ledger.values()].filter((l) => l.controlKind === 'INVENTORY').map((l) => l.accountCode);
        const waits = await stockWaitsInTx(db, tenantId, bookId, endDay);
        const page = await differencesInTx(db, tenantId, bookId, endDay, ids, after, take);
        return {
            periodCode, periodStatus: period?.status ?? 'OPEN', startDay, endDay, currency: COSTING_CURRENCY,
            /** Whether the month's close reads these figures, or a balance a person states. */
            live: await stockIsLiveOn(db, tenantId, bookId, endDay),
            warehouses: await warehouseTotalsInTx(db, tenantId, bookId, startDay, endDay, new Map(warehouses.map((w) => [w.warehouseId, w.warehouseCode]))),
            onTheWay: await onTheWayInTx(db, tenantId, bookId, startDay, endDay),
            accounts: await accountChecksInTx(db, tenantId, bookId, endDay, new Map([...ledger].map(([code, l]) => [code, l.debitMinor - l.creditMinor])), inventoryLedger),
            waiting: waitsView(waits),
            items: page.items, nextCursor: page.nextCursor,
        };
    });
}

function waitsView(w: Awaited<ReturnType<typeof stockWaitsInTx>>) {
    const named: Array<[string, StockWait]> = [
        ...Object.entries(w.held), ['STOCK_NOT_READ', w.unread], ['STOCK_NOT_POSTED', w.unposted], ['STOCK_JOURNAL_DRAFT', w.draftJournals], ['STOCK_COST_UNDECIDED', w.undecided],
        ['STOCK_BILL_NOT_SETTLED', w.billsDue],
    ];
    return named.filter(([, x]) => x.count > 0).map(([code, x]) => ({ code, count: x.count, refs: x.refs }));
}

// ─── Values by warehouse and account ──────────────────────────────────────

async function warehouseTotalsInTx(db: PrismaTx, tenantId: string, bookId: string, startDay: string, endDay: string, codes: ReadonlyMap<string, string>): Promise<StockWarehouseTotals[]> {
    const rows = await db.$queryRawUnsafe<{ warehouseId: string; accountCode: string; effect: ErpValueEffect | 'BEFORE'; quantity: string; valueMinor: string }[]>(
        `SELECT e."warehouseId", p."inventoryAccount" AS "accountCode", CASE WHEN e."entryDay" < $3::date THEN 'BEFORE' ELSE e."effect" END AS "effect",
                SUM(e."quantityDelta")::text AS "quantity", SUM(e."valueDeltaMinor")::text AS "valueMinor"
           FROM "ErpValueEntry" e JOIN "ErpCostPolicy" p ON p."tenantId" = e."tenantId" AND p."id" = e."policyId"
          WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $4::date AND e."warehouseId" = ANY($5::text[]) GROUP BY 1, 2, 3`,
        tenantId, bookId, startDay, endDay, [...codes.keys()],
    );
    type Sums = Record<'opening' | 'in' | 'out' | 'adjustments', { quantity: bigint; valueMinor: bigint }>;
    const zero = () => ({ quantity: ZERO, valueMinor: ZERO });
    const byKey = new Map<string, { warehouseId: string; accountCode: string; sums: Sums }>();
    for (const r of rows) {
        const key = `${r.warehouseId}|${r.accountCode}`;
        const at = byKey.get(key) ?? { warehouseId: r.warehouseId, accountCode: r.accountCode, sums: { opening: zero(), in: zero(), out: zero(), adjustments: zero() } };
        byKey.set(key, at);
        const sum = at.sums[r.effect === 'BEFORE' ? 'opening' : stockBucketOf(r.effect)];
        sum.quantity += quantityOf(r.quantity);
        sum.valueMinor += BigInt(r.valueMinor);
    }
    return [...byKey.values()].map(({ warehouseId, accountCode, sums }) => {
        const all = Object.values(sums);
        return {
            warehouseId, warehouseCode: codes.get(warehouseId) ?? '', accountCode,
            opening: total(sums.opening.quantity, sums.opening.valueMinor), in: total(sums.in.quantity, sums.in.valueMinor), out: total(sums.out.quantity, sums.out.valueMinor),
            adjustments: total(sums.adjustments.quantity, sums.adjustments.valueMinor),
            closing: total(all.reduce((s, x) => s + x.quantity, ZERO), all.reduce((s, x) => s + x.valueMinor, ZERO)),
        };
    }).sort((a, b) => (`${a.warehouseCode}|${a.accountCode}` < `${b.warehouseCode}|${b.accountCode}` ? -1 : 1));
}

/** Goods between two warehouses of the book: in neither, and still on the inventory account. */
async function onTheWayInTx(db: PrismaTx, tenantId: string, bookId: string, startDay: string, endDay: string) {
    const rows = await db.$queryRawUnsafe<{ accountCode: string; opening: string; closing: string }[]>(
        `SELECT l."accountCode", COALESCE(SUM(l."amountMinor") FILTER (WHERE e."entryDay" < $3::date), 0)::text AS "opening", SUM(l."amountMinor")::text AS "closing"
           FROM "ErpValueEntry" e JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'TRANSIT'
          WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $4::date GROUP BY 1 ORDER BY 1`,
        tenantId, bookId, startDay, endDay,
    );
    return rows.map((r) => ({ accountCode: r.accountCode, openingMinor: r.opening, closingMinor: r.closing }));
}

async function accountChecksInTx(
    db: PrismaTx, tenantId: string, bookId: string, endDay: string, ledger: ReadonlyMap<string, bigint>, inventoryAccounts: readonly string[],
): Promise<StockAccountCheck[]> {
    const accounts = await stockAccountsInTx(db, tenantId, bookId, endDay);
    const known = new Set(accounts.map((a) => a.accountCode));
    const all = [
        ...accounts, ...inventoryAccounts.filter((c) => !known.has(c)).map((accountCode) => ({ accountCode, accountKind: 'INVENTORY' as const, valueMinor: ZERO, onTheWayMinor: ZERO, entries: 0 })),
    ].filter((a) => a.entries > 0 || (ledger.get(a.accountCode) ?? ZERO) !== ZERO);
    const waiting = await db.$queryRawUnsafe<{ accountCode: string; amount: string }[]>(
        `SELECT l."accountCode", SUM(l."amountMinor")::text AS "amount" FROM "ErpValueEntry" e
           JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id" LEFT JOIN "ErpValueBatch" b ON b."tenantId" = e."tenantId" AND b."id" = e."batchId"
          WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $3::date AND b."batchStatus" IS DISTINCT FROM 'POSTED' GROUP BY 1`,
        tenantId, bookId, endDay,
    );
    const notPosted = new Map(waiting.map((r) => [r.accountCode, r.amount]));
    const differing = all.filter((a) => (ledger.get(a.accountCode) ?? ZERO) !== a.valueMinor).map((a) => a.accountCode);
    const others = differing.length === 0 ? [] : await db.$queryRawUnsafe<{ accountCode: string; count: number; journalId: string; number: number | null; day: string; amount: string; restricted: boolean }[]>(
        `SELECT * FROM (
            SELECT a."code" AS "accountCode", j."id" AS "journalId", j."number", to_char(j."entryDate", 'YYYY-MM-DD') AS "day", SUM(l."debitMinor"::bigint - l."creditMinor")::text AS "amount", j."restricted",
                   (COUNT(*) OVER (PARTITION BY a."code"))::int AS "count", ROW_NUMBER() OVER (PARTITION BY a."code" ORDER BY j."entryDate" DESC, j."number" DESC) AS "place"
              FROM "ErpAccount" a JOIN "ErpJournalLine" l ON l."tenantId" = a."tenantId" AND l."accountId" = a."id"
              JOIN "ErpJournal" j ON j."tenantId" = l."tenantId" AND j."id" = l."journalId" AND j."status" = 'POSTED' AND j."currency" = '${COSTING_CURRENCY}' AND j."entryDate" <= $4::date
             WHERE a."tenantId" = $1 AND a."bookId" = $2 AND a."code" = ANY($3::text[])
               AND NOT EXISTS (SELECT 1 FROM "ErpSourceEvent" s WHERE s."tenantId" = j."tenantId" AND s."journalId" = j."id" AND s."sourceSystem" = 'ERP_STOCK_COST')
             GROUP BY a."code", j."id", j."number", j."entryDate", j."restricted") x WHERE x."place" <= ${JOURNALS_MAX} ORDER BY x."accountCode", x."place"`,
        tenantId, bookId, differing, endDay,
    );
    return all.map((a) => {
        const booked = ledger.get(a.accountCode) ?? ZERO;
        const own = others.filter((o) => o.accountCode === a.accountCode);
        return {
            accountCode: a.accountCode, accountKind: a.accountKind, ledgerMinor: booked.toString(), stockMinor: a.valueMinor.toString(), onTheWayMinor: a.onTheWayMinor.toString(),
            notPostedMinor: notPosted.get(a.accountCode) ?? '0', differenceMinor: (booked - a.valueMinor).toString(),
            // A restricted journal is counted and not shown: its own page asks who may read it.
            otherJournals: { count: own[0]?.count ?? 0, journals: own.filter((o) => !o.restricted).map((o) => ({ journalId: o.journalId, number: o.number, day: o.day, amountMinor: o.amount })) },
        };
    });
}

// ─── What does not agree, by warehouse and item ───────────────────────────

interface PositionRow {
    warehouseId: string; warehouseCode: string; itemId: string; sku: string; unitCode: string; journal: string; valued: string; valueMinor: string; late: string; lateMinor: string; waiting: string; unread: string;
}

async function differencesInTx(
    db: PrismaTx, tenantId: string, bookId: string, endDay: string, warehouseIds: readonly string[], after: readonly string[] | null, take: number,
): Promise<{ items: StockDifference[]; nextCursor: string | null }> {
    const rows = await db.$queryRawUnsafe<PositionRow[]>(
        `SELECT p."warehouseId", w."warehouseCode", p."itemId", i."sku", u."unitCode", p."journal"::text, p."valued"::text, p."valueMinor"::text, p."late"::text, p."lateMinor"::text, p."waiting"::text, p."unread"::text
           FROM (${STOCK_POSITIONS}) p JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."warehouseId" = p."warehouseId"
           JOIN "ErpItem" i ON i."tenantId" = $1 AND i."id" = p."itemId" JOIN "ErpUnit" u ON u."tenantId" = $1 AND u."id" = i."unitId"
          WHERE p."warehouseId" = ANY($4::text[]) AND (p."lateCount" > 0 OR p."waitingCount" > 0 OR p."unreadCount" > 0 OR ${STOCK_UNEXPLAINED} <> 0)
            AND (p."warehouseId", p."itemId") > ($5::text, $6::text) ORDER BY p."warehouseId", p."itemId" LIMIT $7`,
        tenantId, bookId, endDay, warehouseIds, after?.[0] ?? '', after?.[1] ?? '', take + 1,
    );
    const page = rows.slice(0, take);
    const records = page.length === 0 ? new Map<string, { count: number; records: StockRecordLink[] }>() : await recordsInTx(db, tenantId, bookId, endDay, page);
    const last = page[page.length - 1];
    return {
        items: page.map((r) => {
            const p = { journal: quantityOf(r.journal), valued: quantityOf(r.valued), late: quantityOf(r.late), waiting: quantityOf(r.waiting), unread: quantityOf(r.unread) };
            const own = records.get(`${r.warehouseId}|${r.itemId}`);
            return {
                warehouseId: r.warehouseId, warehouseCode: r.warehouseCode, itemId: r.itemId, sku: r.sku, unitCode: r.unitCode, journalQuantity: formatQuantity(p.journal), valuedQuantity: formatQuantity(p.valued),
                valueMinor: r.valueMinor, lateQuantity: formatQuantity(p.late), lateMinor: r.lateMinor, waitingQuantity: formatQuantity(p.waiting), notReadQuantity: formatQuantity(p.unread),
                unexplainedQuantity: formatQuantity(unexplainedQuantity(p)), recordCount: own?.count ?? 0, records: own?.records ?? [],
            };
        }),
        nextCursor: rows.length > take && last ? `${last.warehouseId}:${last.itemId}` : null,
    };
}

type RecordRow = Omit<StockRecordLink, 'quantity' | 'purchaseOrder'> & { warehouseId: string; itemId: string; quantity: string; orderNumber: number | null; count: number };

/** Late entries, what waits, movements not read, and movements read and valued by nothing, the oldest first. */
async function recordsInTx(db: PrismaTx, tenantId: string, bookId: string, endDay: string, of: ReadonlyArray<{ warehouseId: string; itemId: string }>) {
    const rows = await db.$queryRawUnsafe<RecordRow[]>(
        `WITH asked AS (SELECT * FROM unnest($4::text[], $5::text[]) AS a("warehouseId", "itemId")),
         found AS (
            SELECT 'VALUED_LATER' AS "recordKind", e."warehouseId", e."itemId", e."occurredDay", e."entryDay", e."quantityDelta" AS "quantity", e."valueDeltaMinor"::text AS "amountMinor", e."effect",
                   e."id" AS "entryId", e."entryNo", NULL AS "holdId", NULL AS "holdCode", e."movementLineId", e."adjustmentLineId", e."billMatchLineId", e."purchaseOrderLineId"
              FROM "ErpValueEntry" e JOIN asked a ON a."warehouseId" = e."warehouseId" AND a."itemId" = e."itemId"
             WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."occurredDay" <= $3::date AND e."entryDay" > $3::date AND (e."quantityDelta" <> 0 OR e."valueDeltaMinor" <> 0)
            UNION ALL
            SELECT 'WAITING', h."warehouseId", h."itemId", h."occurredDay", NULL, h."quantity", NULL, NULL, NULL, NULL, h."id", h."holdCode", h."movementLineId", h."statedLineId", NULL, NULL
              FROM "ErpCostHold" h JOIN asked a ON a."warehouseId" = h."warehouseId" AND a."itemId" = h."itemId"
             WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= $3::date
            UNION ALL
            SELECT CASE WHEN m."movementNumber" > COALESCE(s."throughMovementNumber", 0) THEN 'NOT_READ' ELSE 'NOT_VALUED' END, l."warehouseId", l."itemId",
                   (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date, NULL, l."onHandDelta", NULL, NULL, NULL, NULL, NULL, NULL, l."id", NULL, NULL, NULL
              FROM "ErpWarehouseBook" w JOIN "ErpBook" k ON k."tenantId" = w."tenantId" AND k."id" = w."bookId" LEFT JOIN "ErpCostingState" s ON s."tenantId" = w."tenantId" AND s."bookId" = w."bookId"
              JOIN "ErpStockMovement" m ON m."tenantId" = w."tenantId" AND m."warehouseId" = w."warehouseId" AND m."movementNumber" > w."startAfterNumber"
              JOIN "ErpStockMovementLine" l ON l."tenantId" = m."tenantId" AND l."movementId" = m."id" AND l."onHandDelta" <> 0 AND l."kind" <> 'RELOCATION'
              JOIN asked a ON a."warehouseId" = l."warehouseId" AND a."itemId" = l."itemId"
             WHERE w."tenantId" = $1 AND w."bookId" = $2 AND (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date <= $3::date
               AND NOT EXISTS (SELECT 1 FROM "ErpValueEntry" e WHERE e."tenantId" = $1 AND e."movementLineId" = l."id")
               AND NOT EXISTS (SELECT 1 FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."movementLineId" = l."id")),
         placed AS (SELECT f.*, (COUNT(*) OVER (PARTITION BY f."warehouseId", f."itemId"))::int AS "count",
                           ROW_NUMBER() OVER (PARTITION BY f."warehouseId", f."itemId" ORDER BY f."occurredDay", f."entryNo", f."movementLineId", f."holdId") AS "place" FROM found f)
         SELECT p."recordKind", p."warehouseId", p."itemId", to_char(p."occurredDay", 'YYYY-MM-DD') AS "occurredDay", to_char(p."entryDay", 'YYYY-MM-DD') AS "entryDay", p."quantity"::text AS "quantity", p."amountMinor",
                p."effect", p."entryId", p."entryNo", p."holdId", p."holdCode", m."id" AS "movementId", m."movementNumber", c."id" AS "correctionId", c."correctionNumber",
                d."id" AS "adjustmentId", d."adjustmentNo", o."id" AS "purchaseOrderId", o."orderNumber", bm."billId", p."count"
           FROM placed p
           LEFT JOIN "ErpStockMovementLine" l ON l."tenantId" = $1 AND l."id" = p."movementLineId" LEFT JOIN "ErpStockMovement" m ON m."tenantId" = $1 AND m."id" = l."movementId"
           LEFT JOIN "ErpStockCorrection" c ON c."tenantId" = $1 AND m."sourceKind" = 'CORRECTION' AND c."id" = m."sourceId"
           LEFT JOIN "ErpCostAdjustmentLine" dl ON dl."tenantId" = $1 AND dl."id" = p."adjustmentLineId" LEFT JOIN "ErpCostAdjustment" d ON d."tenantId" = $1 AND d."id" = dl."adjustmentId"
           LEFT JOIN "ErpBillMatchLine" bl ON bl."tenantId" = $1 AND bl."id" = p."billMatchLineId" LEFT JOIN "ErpBillMatch" bm ON bm."tenantId" = $1 AND bm."id" = bl."matchId"
           LEFT JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = $1 AND pl."id" = COALESCE(p."purchaseOrderLineId", CASE WHEN m."sourceKind" = 'PURCHASE_ORDER' THEN l."sourceLineId" END)
           LEFT JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = pl."orderId"
          WHERE p."place" <= ${STOCK_REFS_MAX} ORDER BY p."warehouseId", p."itemId", p."place"`,
        tenantId, bookId, endDay, of.map((x) => x.warehouseId), of.map((x) => x.itemId),
    );
    const byKey = new Map<string, { count: number; records: StockRecordLink[] }>();
    for (const { warehouseId, itemId, count, orderNumber, ...r } of rows) {
        const key = `${warehouseId}|${itemId}`;
        const own = byKey.get(key) ?? { count, records: [] };
        byKey.set(key, own);
        own.records.push({ ...r, quantity: formatQuantity(quantityOf(r.quantity)), purchaseOrder: orderNumber === null ? null : purchaseOrderLabel(orderNumber) });
    }
    return byKey;
}

// ─── Goods received and not billed ────────────────────────────────────────

/** One purchase order line with something left on the account for goods not billed. */
export interface GoodsNotBilled {
    readonly purchaseOrderLineId: string;
    readonly purchaseOrderId: string;
    readonly purchaseOrder: string;
    readonly lineNo: number;
    readonly supplierId: string;
    readonly supplierLabel: string;
    readonly warehouseId: string;
    readonly warehouseCode: string;
    readonly itemId: string;
    readonly sku: string;
    readonly unitCode: string;
    /** Received less what went back to the supplier, since the warehouse came into the book. */
    readonly receivedQuantity: string;
    readonly billedQuantity: string;
    /** What is owed for it, positive; negative where goods were billed and have not come. */
    readonly openMinor: string;
    /** The day the oldest goods not billed came in, and how many days ago. */
    readonly openSince: string | null;
    readonly ageDays: number | null;
}

/** What came in and was not billed by a day, order line by order line. */
export async function listErpGoodsNotBilled(ctx: RequestContext, bookId: string, input: { asOf?: string; cursor?: string; pageSize?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const asked = input.asOf === undefined ? null : cleanCostingDay(input.asOf, 'asOf');
    if (input.cursor !== undefined && !isErpRecordId(input.cursor)) throw badRequest('This page could not be read.', { reason: 'ERP_FIELD_INVALID', field: 'cursor' });
    const take = erpPageSize(input.pageSize);
    return runCostingTx(ctx, async (db) => {
        const { tenantId } = ctx;
        const book = await readCostingBook(db, ctx, bookId);
        const asOf = asked ?? dayInZone(new Date(), book.timeZone);
        const [sums] = await db.$queryRawUnsafe<{ open: string; without: string }[]>(
            `SELECT COALESCE(-SUM(l."amountMinor"), 0)::text AS "open", COALESCE(-SUM(l."amountMinor") FILTER (WHERE e."purchaseOrderLineId" IS NULL), 0)::text AS "without"
               FROM "ErpValueEntry" e JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED'
              WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $3::date`,
            tenantId, bookId, asOf,
        );
        const rows = await db.$queryRawUnsafe<{
            id: string; orderId: string; orderNumber: number; lineNo: number; supplierId: string; supplierLabel: string; warehouseId: string; warehouseCode: string; itemId: string; sku: string; unitCode: string;
            received: string; back: string; billed: string; open: string;
        }[]>(
            `WITH line AS (
                SELECT e."purchaseOrderLineId" AS "id", COALESCE(SUM(e."quantityDelta") FILTER (WHERE e."effect" = 'RECEIPT' OR e."effect" = 'UNDO' AND was."effect" = 'RECEIPT'), 0) AS "received",
                       COALESCE(-SUM(e."quantityDelta") FILTER (WHERE e."effect" = 'SUPPLIER_RETURN' OR e."effect" = 'UNDO' AND was."effect" = 'SUPPLIER_RETURN'), 0) AS "back", -SUM(r."amount") AS "open",
                       COALESCE(SUM(b."billedQuantity") FILTER (WHERE e."effect" = 'BILL_CLEARING'), 0) - COALESCE(SUM(b."billedQuantity") FILTER (WHERE e."effect" = 'BILL_UNDONE'), 0) AS "billed"
                  FROM "ErpValueEntry" e LEFT JOIN "ErpValueEntry" was ON was."tenantId" = e."tenantId" AND was."id" = e."undoesEntryId"
                  LEFT JOIN "ErpBillMatchLine" b ON b."tenantId" = e."tenantId" AND b."id" = e."billMatchLineId"
                  JOIN LATERAL (SELECT COALESCE(SUM(l."amountMinor"), 0) AS "amount" FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED') r ON true
                 WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $3::date AND e."purchaseOrderLineId" > $4 GROUP BY 1 HAVING SUM(r."amount") <> 0)
             SELECT line."id", o."id" AS "orderId", o."orderNumber", pl."lineNo", o."supplierId", s."legalName" AS "supplierLabel", o."warehouseId", w."warehouseCode", pl."itemId", i."sku", u."unitCode",
                    line."received"::text, line."back"::text, line."billed"::text, line."open"::text
               FROM line JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = $1 AND pl."id" = line."id" JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = pl."orderId"
               JOIN "ErpSupplier" s ON s."tenantId" = $1 AND s."id" = o."supplierId" JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."warehouseId" = o."warehouseId" JOIN "ErpItem" i ON i."tenantId" = $1 AND i."id" = pl."itemId"
               JOIN "ErpUnit" u ON u."tenantId" = $1 AND u."id" = i."unitId" ORDER BY line."id" LIMIT $5`,
            tenantId, bookId, asOf, input.cursor ?? '', take + 1,
        );
        const page = rows.slice(0, take);
        const receipts = new Map<string, { day: string; quantity: bigint }[]>();
        if (page.length > 0) {
            const days = await db.erpValueEntry.groupBy({
                by: ['purchaseOrderLineId', 'occurredDay'], where: { tenantId, bookId, purchaseOrderLineId: { in: page.map((r) => r.id) }, effect: 'RECEIPT', entryDay: { lte: dayAsDate(asOf) } },
                _sum: { quantityDelta: true }, orderBy: [{ purchaseOrderLineId: 'asc' }, { occurredDay: 'asc' }],
            });
            for (const d of days) {
                const list = receipts.get(d.purchaseOrderLineId as string) ?? [];
                receipts.set(d.purchaseOrderLineId as string, list);
                list.push({ day: dateAsDay(d.occurredDay), quantity: quantityOf(d._sum.quantityDelta ?? '0') });
            }
        }
        const lines = page.map((r): GoodsNotBilled => {
            const came = receipts.get(r.id) ?? [];
            const all = came.reduce((s, x) => s + x.quantity, ZERO);
            const [received, back, billed] = [quantityOf(r.received), quantityOf(r.back), quantityOf(r.billed)];
            // Receipts undone and goods sent back leave from the oldest, as the bills do.
            const since = openSince(came, all - received + back + billed);
            return {
                purchaseOrderLineId: r.id, purchaseOrderId: r.orderId, purchaseOrder: purchaseOrderLabel(r.orderNumber), lineNo: r.lineNo, supplierId: r.supplierId, supplierLabel: r.supplierLabel, warehouseId: r.warehouseId,
                warehouseCode: r.warehouseCode, itemId: r.itemId, sku: r.sku, unitCode: r.unitCode, receivedQuantity: formatQuantity(received - back), billedQuantity: formatQuantity(billed), openMinor: r.open,
                openSince: since, ageDays: since === null ? null : daysBetween(since, asOf),
            };
        });
        return {
            asOf, currency: COSTING_CURRENCY,
            /** Everything open by the day, and the part that came on no order. */
            openMinor: sums.open, withoutOrderMinor: sums.without,
            lines, nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}
