/**
 * Stock at the end of a day, as the month close, the reconciliation report
 * and the stock file on demand all read it (Inflect Business P26.2): what the
 * value entries say of each account, what the stock journal says of each item
 * in each warehouse, and what still waits. Everything is added up in the
 * database; nothing here writes.
 *
 * The three conditions of `stockWaitsInTx` that end in "not costed" are the
 * ones the trigger `erp_period_stock_costed` asks before a month may leave
 * OPEN, so a person is told in words before the database refuses.
 *
 * @module usecases/erp/costing/month-stock
 */
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { ErpCostHoldCode } from '@/lib/erp/costing/contract';
import { STOCK_WAIT_OF, type StockPosition, type StockWaitCode } from '@/lib/erp/costing/reconciliation';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { quantityOf } from '@/lib/erp/quantity';
import { readUnsettledBills } from './bills';
import { BOOK_ROWS_MAX, readWhole } from './stored-reads';

/** Records one cause names; its count is always whole. */
export const STOCK_REFS_MAX = 20;

/** The day the first warehouse came into the book, or `null` where none did. */
export async function firstOpeningDay(db: PrismaTx, tenantId: string, bookId: string): Promise<string | null> {
    const { _min } = await db.erpWarehouseBook.aggregate({ where: { tenantId, bookId }, _min: { openingDay: true } });
    return _min.openingDay ? dateAsDay(_min.openingDay) : null;
}

/**
 * Whether ERP keeps the book's stock value at the end of this day. A month
 * that ended before the first warehouse came in was never kept here, so its
 * balance is still the one a person states.
 */
export async function stockIsLiveOn(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<boolean> {
    const opening = await firstOpeningDay(db, tenantId, bookId);
    return opening !== null && opening <= endDay;
}

// ─── What waits ───────────────────────────────────────────────────────────

/** Movements of the book's warehouses that no costing run has read. $1 tenant, $2 book, $3 last day. */
const UNREAD = `
    FROM "ErpWarehouseBook" w
    JOIN "ErpBook" k ON k."tenantId" = w."tenantId" AND k."id" = w."bookId"
    LEFT JOIN "ErpCostingState" s ON s."tenantId" = w."tenantId" AND s."bookId" = w."bookId"
    JOIN "ErpStockMovement" m ON m."tenantId" = w."tenantId" AND m."warehouseId" = w."warehouseId" AND m."movementNumber" > GREATEST(COALESCE(s."throughMovementNumber", 0), w."startAfterNumber")
   WHERE w."tenantId" = $1 AND w."bookId" = $2 AND (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date <= $3::date
     AND EXISTS (SELECT 1 FROM "ErpStockMovementLine" l JOIN "ErpCostEvent" c ON c."tenantId" = l."tenantId" AND c."movementLineId" = l."id" WHERE l."tenantId" = m."tenantId" AND l."movementId" = m."id")`;

/** Value entries no posted batch holds. */
const UNPOSTED = `
    FROM "ErpValueEntry" e LEFT JOIN "ErpValueBatch" b ON b."tenantId" = e."tenantId" AND b."id" = e."batchId"
   WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $3::date AND b."batchStatus" IS DISTINCT FROM 'POSTED'`;

export interface StockWait {
    readonly refs: readonly string[];
    readonly count: number;
}

export interface StockWaits {
    /** What has no value yet, by what a person does about it: `warehouse/item`. */
    readonly held: Readonly<Record<StockWaitCode, StockWait>>;
    /** The same by the reason it was held for. */
    readonly heldByCode: ReadonlyArray<readonly [string, number]>;
    /** Movement numbers. */
    readonly unread: StockWait;
    /** Days whose value is not in the ledger. */
    readonly unposted: StockWait;
    /** Batches whose journal waits as a draft. */
    readonly draftJournals: StockWait;
    /** Costs somebody stated and nobody decided. */
    readonly undecided: StockWait;
    /** Order lines whose posted bill the next run would settle. */
    readonly billsDue: StockWait;
}

/** Everything that may still change the stock value of a month that ends on this day. */
export async function stockWaitsInTx(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<StockWaits> {
    const day = dayAsDate(endDay);
    const holds = await db.$queryRawUnsafe<{ code: ErpCostHoldCode; count: number; refs: string[] }[]>(
        `SELECT x."code", COUNT(*)::int AS "count", (array_agg(x."ref" ORDER BY x."movementNumber", x."ref") FILTER (WHERE x."place" <= ${STOCK_REFS_MAX})) AS "refs" FROM (
            SELECT h."holdCode" AS "code", h."movementNumber", w."warehouseCode" || '/' || i."sku" AS "ref", ROW_NUMBER() OVER (PARTITION BY h."holdCode" ORDER BY h."movementNumber", w."warehouseCode", i."sku") AS "place"
              FROM "ErpCostHold" h JOIN "ErpWarehouseBook" w ON w."tenantId" = h."tenantId" AND w."warehouseId" = h."warehouseId" JOIN "ErpItem" i ON i."tenantId" = h."tenantId" AND i."id" = h."itemId"
             WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= $3::date) x GROUP BY 1 ORDER BY 1`,
        tenantId, bookId, endDay,
    );
    const held: Record<StockWaitCode, StockWait> = {
        STOCK_COST_MISSING: NOTHING, STOCK_POLICY_MISSING: NOTHING, STOCK_VALUE_TOO_LARGE: NOTHING, STOCK_BEHIND: NOTHING,
    };
    for (const h of holds) {
        const code = STOCK_WAIT_OF[h.code];
        held[code] = { refs: [...new Set([...held[code].refs, ...h.refs])].slice(0, STOCK_REFS_MAX), count: held[code].count + h.count };
    }
    const unread = await waitOf(db, `SELECT m."movementNumber"::text AS "ref", m."movementNumber" AS "at" ${UNREAD}`, [tenantId, bookId, endDay]);
    const unposted = await waitOf(db, `SELECT DISTINCT to_char(e."entryDay", 'YYYY-MM-DD') AS "ref", e."entryDay" AS "at" ${UNPOSTED}`, [tenantId, bookId, endDay]);
    const draftJournals = await waitOf(
        db,
        `SELECT 'SV-' || b."batchNo" AS "ref", b."batchNo" AS "at" FROM "ErpValueBatch" b
           JOIN "ErpSourceEvent" s ON s."tenantId" = b."tenantId" AND s."bookId" = b."bookId" AND s."eventId" = 'stock-cost:' || b."id" || ':' || b."attempt"
           JOIN "ErpJournal" j ON j."tenantId" = s."tenantId" AND j."id" = s."journalId" AND j."status" = 'DRAFT'
          WHERE b."tenantId" = $1 AND b."bookId" = $2 AND b."batchStatus" = 'PREPARED' AND b."entryDay" <= $3::date`,
        [tenantId, bookId, endDay],
    );
    const undecidedWhere = { tenantId, bookId, adjustmentStatus: 'PREPARED', adjustmentDay: { lte: day } };
    const undecidedCount = await db.erpCostAdjustment.count({ where: undecidedWhere });
    const undecided = await db.erpCostAdjustment.findMany({ where: undecidedWhere, orderBy: { adjustmentNo: 'asc' }, take: STOCK_REFS_MAX, select: { adjustmentNo: true } });
    const bills = await readUnsettledBills(db, tenantId, bookId, endDay, STOCK_REFS_MAX);
    return {
        held, heldByCode: holds.map((h) => [h.code, h.count] as const), unread, unposted, draftJournals,
        undecided: { refs: undecided.map((a) => String(a.adjustmentNo)), count: undecidedCount },
        billsDue: { refs: bills.lines.map((l) => `${purchaseOrderLabel(l.orderNumber)}/${l.lineNo}`), count: bills.count },
    };
}

const NOTHING: StockWait = { refs: [], count: 0 };

async function waitOf(db: PrismaTx, rows: string, params: readonly unknown[]): Promise<StockWait> {
    const found = await db.$queryRawUnsafe<{ ref: string; count: number }[]>(
        `SELECT r."ref", (COUNT(*) OVER ())::int AS "count" FROM (${rows}) r ORDER BY r."at" LIMIT ${STOCK_REFS_MAX}`, ...params,
    );
    return found.length === 0 ? NOTHING : { refs: found.map((r) => r.ref), count: found[0].count };
}

/** Whether the database would keep the month open: stock moved in it, or before it, is not valued or not posted. */
export async function stockIsNotCosted(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<boolean> {
    const [{ waits }] = await db.$queryRawUnsafe<{ waits: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM "ErpWarehouseBook" w WHERE w."tenantId" = $1 AND w."bookId" = $2)
            AND (EXISTS (SELECT 1 FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= $3::date)
                 OR EXISTS (SELECT 1 ${UNREAD}) OR EXISTS (SELECT 1 ${UNPOSTED})) AS "waits"`,
        tenantId, bookId, endDay,
    );
    return waits;
}

// ─── What the value entries say of the accounts ───────────────────────────

export interface StockAccount {
    readonly accountCode: string;
    /** `INVENTORY`: goods in the warehouses and on their way between them. `RECEIVED`: goods received and not billed. */
    readonly accountKind: 'INVENTORY' | 'RECEIVED';
    /** Debit positive, as the ledger has it. */
    readonly valueMinor: bigint;
    /** The part of an inventory account that is on its way between warehouses. */
    readonly onTheWayMinor: bigint;
    readonly entries: number;
}

/**
 * The accounts stock is kept on and what the entries up to the day put there.
 * An inventory account counts goods only: an opening value stated against the
 * same account was in the ledger before ERP kept the stock, so its other side
 * is not taken off.
 */
export async function stockAccountsInTx(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<StockAccount[]> {
    const rows = await db.$queryRawUnsafe<{ accountCode: string; goods: string; way: string; all: string; entries: number; stock: boolean; received: boolean }[]>(
        `SELECT l."accountCode", COALESCE(SUM(l."amountMinor") FILTER (WHERE l."accountRole" IN ('INVENTORY', 'TRANSIT')), 0)::text AS "goods",
                COALESCE(SUM(l."amountMinor") FILTER (WHERE l."accountRole" = 'TRANSIT'), 0)::text AS "way", SUM(l."amountMinor")::text AS "all", COUNT(DISTINCT e."id")::int AS "entries",
                bool_or(l."accountRole" IN ('INVENTORY', 'TRANSIT')) AS "stock", bool_or(l."accountRole" = 'RECEIVED') AS "received"
           FROM "ErpValueEntry" e JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id"
          WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryDay" <= $3::date GROUP BY 1`,
        tenantId, bookId, endDay,
    );
    const policies = readWhole(await db.erpCostPolicy.findMany({
        where: { tenantId, bookId, policyStatus: 'APPROVED' }, select: { inventoryAccount: true, receivedAccount: true }, take: BOOK_ROWS_MAX + 1,
    }), BOOK_ROWS_MAX);
    const received = new Set([...policies.map((p) => p.receivedAccount), ...rows.filter((r) => r.received).map((r) => r.accountCode)]);
    const inventory = new Set([...policies.map((p) => p.inventoryAccount), ...rows.filter((r) => r.stock).map((r) => r.accountCode)]);
    const byCode = new Map(rows.map((r) => [r.accountCode, r]));
    const of = (accountCode: string, accountKind: StockAccount['accountKind']): StockAccount => {
        const r = byCode.get(accountCode);
        return {
            accountCode, accountKind, entries: r?.entries ?? 0,
            valueMinor: BigInt((accountKind === 'INVENTORY' ? r?.goods : r?.all) ?? 0), onTheWayMinor: BigInt(accountKind === 'INVENTORY' ? r?.way ?? 0 : 0),
        };
    };
    return [...[...inventory].sort().map((c) => of(c, 'INVENTORY')), ...[...received].sort().map((c) => of(c, 'RECEIVED'))];
}

// ─── What the stock journal says of the goods ─────────────────────────────

/**
 * One row a warehouse and item: on hand by the journal and by the entries at
 * the end of $3, and what explains the rest. The opening quantity of a
 * warehouse is the one its holds were made with; they stay when valued.
 */
export const STOCK_POSITIONS = `
    SELECT x."warehouseId", x."itemId", SUM(x."journal") AS "journal", SUM(x."valued") AS "valued", SUM(x."valueMinor") AS "valueMinor", SUM(x."late") AS "late", SUM(x."lateMinor") AS "lateMinor",
           SUM(x."lateCount") AS "lateCount", SUM(x."waiting") AS "waiting", SUM(x."waitingCount") AS "waitingCount", SUM(x."unread") AS "unread", SUM(x."unreadCount") AS "unreadCount" FROM (
        SELECT h."warehouseId", h."itemId", h."quantity" AS "journal", 0 AS "valued", 0 AS "valueMinor", 0 AS "late", 0 AS "lateMinor", 0 AS "lateCount", 0 AS "waiting", 0 AS "waitingCount", 0 AS "unread", 0 AS "unreadCount"
          FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."movementLineId" IS NULL AND h."occurredDay" <= $3::date
        UNION ALL
        SELECT l."warehouseId", l."itemId", l."onHandDelta", 0, 0, 0, 0, 0, 0, 0,
               CASE WHEN m."movementNumber" > COALESCE(s."throughMovementNumber", 0) THEN l."onHandDelta" ELSE 0 END, CASE WHEN m."movementNumber" > COALESCE(s."throughMovementNumber", 0) THEN 1 ELSE 0 END
          FROM "ErpWarehouseBook" w JOIN "ErpBook" k ON k."tenantId" = w."tenantId" AND k."id" = w."bookId"
          LEFT JOIN "ErpCostingState" s ON s."tenantId" = w."tenantId" AND s."bookId" = w."bookId"
          JOIN "ErpStockMovement" m ON m."tenantId" = w."tenantId" AND m."warehouseId" = w."warehouseId" AND m."movementNumber" > w."startAfterNumber"
          JOIN "ErpStockMovementLine" l ON l."tenantId" = m."tenantId" AND l."movementId" = m."id" AND l."onHandDelta" <> 0 AND l."kind" <> 'RELOCATION'
         WHERE w."tenantId" = $1 AND w."bookId" = $2 AND (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date <= $3::date
        UNION ALL
        SELECT e."warehouseId", e."itemId", 0, CASE WHEN e."entryDay" <= $3::date THEN e."quantityDelta" ELSE 0 END, CASE WHEN e."entryDay" <= $3::date THEN e."valueDeltaMinor" ELSE 0 END,
               CASE WHEN e."entryDay" > $3::date THEN e."quantityDelta" ELSE 0 END, CASE WHEN e."entryDay" > $3::date THEN e."valueDeltaMinor" ELSE 0 END,
               CASE WHEN e."entryDay" > $3::date AND (e."quantityDelta" <> 0 OR e."valueDeltaMinor" <> 0) THEN 1 ELSE 0 END, 0, 0, 0, 0
          FROM "ErpValueEntry" e WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."occurredDay" <= $3::date
        UNION ALL
        SELECT h."warehouseId", h."itemId", 0, 0, 0, 0, 0, 0, h."quantity", 1, 0, 0
          FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= $3::date
    ) x GROUP BY 1, 2`;

/** What no known cause explains, in SQL as in `unexplainedQuantity`. */
export const STOCK_UNEXPLAINED = `(p."journal" - p."valued" - p."late" - p."waiting" - p."unread")`;

export interface StockPositionRow extends StockPosition {
    /** `warehouse/item`. */
    readonly ref: string;
    readonly lateMinor: bigint;
}

export interface StockPositionsSummary {
    /** Changes with any quantity or value of any position. */
    readonly digest: string;
    /** Positions there are at all. */
    readonly count: number;
    readonly differs: StockWait;
    /** Goods moved by the day and valued later: the first positions, and how many. */
    readonly late: { readonly rows: readonly StockPositionRow[]; readonly count: number; readonly amountMinor: bigint };
    /** Pools whose layers do not add up to them, now. */
    readonly layersDiffer: StockWait;
}

interface PositionSql { ref: string; journal: string; valued: string; late: string; waiting: string; unread: string; lateMinor: string }

/** Names a position as `warehouse/item`. */
const NAMED = `JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."warehouseId" = p."warehouseId" JOIN "ErpItem" i ON i."tenantId" = $1 AND i."id" = p."itemId"`;
const REF = `w."warehouseCode" || '/' || i."sku"`;

/** Every item in every warehouse at the end of the day, in one digest, with the ones that need a word. */
export async function stockPositionsInTx(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<StockPositionsSummary> {
    const [whole] = await db.$queryRawUnsafe<{ digest: string; count: number; differs: number; differRefs: string[]; lateCount: number; lateMinor: string; lateRows: PositionSql[] }[]>(
        `WITH p AS MATERIALIZED (${STOCK_POSITIONS})
         SELECT md5(COALESCE(string_agg(concat_ws('~', p."warehouseId", p."itemId", p."journal", p."valued", p."valueMinor", p."late", p."lateMinor", p."waiting", p."unread"), '|' ORDER BY p."warehouseId", p."itemId"), '')) AS "digest",
                COUNT(*)::int AS "count", (COUNT(*) FILTER (WHERE ${STOCK_UNEXPLAINED} <> 0))::int AS "differs", COALESCE(SUM(p."lateCount"), 0)::int AS "lateCount", COALESCE(SUM(p."lateMinor"), 0)::text AS "lateMinor",
                ARRAY(SELECT ${REF} FROM p ${NAMED} WHERE ${STOCK_UNEXPLAINED} <> 0 ORDER BY 1 LIMIT ${STOCK_REFS_MAX}) AS "differRefs",
                COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r."ref") FROM (
                    SELECT ${REF} AS "ref", p."journal"::text, p."valued"::text, p."late"::text, p."waiting"::text, p."unread"::text, p."lateMinor"::text FROM p ${NAMED}
                     WHERE p."lateCount" > 0 ORDER BY 1 LIMIT ${STOCK_REFS_MAX}) r), '[]'::jsonb) AS "lateRows"
           FROM p`,
        tenantId, bookId, endDay,
    );
    const layersDiffer = await waitOf(
        db,
        `SELECT ${REF} AS "ref", ${REF} AS "at" FROM "ErpValuePool" p
           LEFT JOIN (SELECT y."poolId", SUM(y."quantity") AS "quantity", SUM(y."valueMinor") AS "valueMinor" FROM "ErpCostLayer" y WHERE y."tenantId" = $1 AND y."quantity" > 0 GROUP BY 1) held ON held."poolId" = p."id"
           ${NAMED}
          WHERE p."tenantId" = $1 AND p."bookId" = $2 AND CASE WHEN p."costMethod" = 'FIFO' THEN (COALESCE(held."quantity", 0), COALESCE(held."valueMinor", 0)) IS DISTINCT FROM (p."quantity", p."valueMinor"::bigint) ELSE COALESCE(held."quantity", 0) <> 0 END`,
        [tenantId, bookId],
    );
    return {
        digest: whole.digest, count: whole.count, differs: { refs: whole.differRefs, count: whole.differs }, layersDiffer,
        late: {
            count: whole.lateCount, amountMinor: BigInt(whole.lateMinor),
            rows: whole.lateRows.map((r) => ({
                ref: r.ref, journal: quantityOf(r.journal), valued: quantityOf(r.valued), late: quantityOf(r.late), waiting: quantityOf(r.waiting), unread: quantityOf(r.unread), lateMinor: BigInt(r.lateMinor),
            })),
        },
    };
}
