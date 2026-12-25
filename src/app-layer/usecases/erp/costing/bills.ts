/**
 * Supplier bills and the goods they are for (Inflect Business P26.1).
 *
 * A posted bill that a person matched to an order clears what those goods
 * were received at. The scan finds order lines where the bills and the stock
 * books may differ; each is then read whole and only the difference is booked,
 * so a pass that finds nothing new writes nothing.
 *
 * @module usecases/erp/costing/bills
 */
import type { PrismaTx } from '@/lib/db-context';
import { planOrderLineBills, type BilledOrderLine, type BilledPart, type BillPlan } from '@/lib/erp/costing/bills';
import { NoOpenMonth, policyFor, poolKey, StockValuing } from '@/lib/erp/costing/run';
import { quantityOf } from '@/lib/erp/quantity';
import { loadCostingFacts, storeValuing, type CostingBook } from './facts';

const ZERO = BigInt(0);
/** Order lines settled in one transaction. */
export const BILL_LINES_PER_STEP = 100;

/** Every matched part of a posted bill of the book, with what was cleared for it. */
const PARTS = `
    SELECT ml."id" AS "matchLineId", ml."purchaseOrderLineId" AS "orderLineId", ml."billedQuantity" AS "quantity", ml."billedNetMinor" AS "netMinor", b."netMinor" AS "billNetMinor",
           b."expenseAccountCode" AS "expenseAccount", b."currency", j."id" AS "journalId", j."entryDate" AS "day", undone."entryDate" AS "reversedOn",
           e."id" AS "entryId", EXISTS (SELECT 1 FROM "ErpValueEntry" u WHERE u."tenantId" = $1 AND u."undoesEntryId" = e."id" AND u."effect" = 'BILL_UNDONE') AS "undone"
      FROM "ErpBillMatchLine" ml
      JOIN "ErpBillMatch" m ON m."tenantId" = ml."tenantId" AND m."id" = ml."matchId" AND m."live" AND m."state" IN ('MATCHED', 'WITHIN_TOLERANCE', 'ACCEPTED')
      JOIN "ErpSupplierBill" b ON b."tenantId" = m."tenantId" AND b."id" = m."billId" AND b."bookId" = $2
      JOIN "ErpSourceEvent" s ON s."tenantId" = b."tenantId" AND s."bookId" = b."bookId" AND s."sourceSystem" = 'ERP_BILLS' AND s."sourceId" = b."id"
      JOIN "ErpJournal" j ON j."tenantId" = s."tenantId" AND j."id" = s."journalId" AND j."status" = 'POSTED'
      LEFT JOIN LATERAL (SELECT r."entryDate" FROM "ErpJournal" r WHERE r."tenantId" = j."tenantId" AND r."reversesJournalId" = j."id" AND r."status" = 'POSTED' ORDER BY r."entryDate" LIMIT 1) undone ON true
      LEFT JOIN "ErpValueEntry" e ON e."tenantId" = ml."tenantId" AND e."billMatchLineId" = ml."id" AND e."effect" = 'BILL_CLEARING'
     WHERE ml."tenantId" = $1`;

/** Order lines whose bills may still have something to book, a page at a time by id. */
export async function readOrderLinesToSettle(db: PrismaTx, tenantId: string, bookId: string, after: string, limit: number): Promise<string[]> {
    const rows = await db.$queryRawUnsafe<{ id: string }[]>(
        `WITH part AS (${PARTS}),
         line AS (
            SELECT p."orderLineId" AS "id", bool_or(p."currency" <> 'EUR') AS "foreign",
                   bool_or(p."entryId" IS NULL AND p."reversedOn" IS NULL AND p."netMinor" <> 0 OR p."entryId" IS NOT NULL AND p."reversedOn" IS NOT NULL AND NOT p."undone") AS "open",
                   COALESCE(SUM(p."quantity") FILTER (WHERE p."reversedOn" IS NULL), 0) AS "quantity", COALESCE(SUM(p."netMinor") FILTER (WHERE p."reversedOn" IS NULL), 0) AS "netMinor", MIN(p."day") AS "firstDay"
              FROM part p GROUP BY p."orderLineId")
         SELECT line."id" FROM line
           JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = $1 AND pl."id" = line."id"
           JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = pl."orderId"
           JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."warehouseId" = o."warehouseId" AND w."bookId" = $2
           JOIN "ErpItem" i ON i."tenantId" = $1 AND i."id" = pl."itemId" AND i."itemKind" = 'GOODS'
          WHERE line."id" > $3 AND (line."foreign" OR line."open" OR line."firstDay" < w."openingDay"
             OR line."netMinor" - round(pl."netMinor" * line."quantity" / pl."baseQuantity") <> COALESCE((
                SELECT -SUM((SELECT COALESCE(SUM(l."amountMinor"), 0) FROM "ErpValueEntryLine" l WHERE l."tenantId" = v."tenantId" AND l."entryId" = v."id" AND l."accountRole" = 'RECEIVED'))
                  FROM "ErpValueEntry" v
                 WHERE v."tenantId" = $1 AND v."purchaseOrderLineId" = line."id" AND v."effect" = 'BILL_VARIANCE'), 0))
          ORDER BY line."id" LIMIT $4`,
        tenantId, bookId, after, limit,
    );
    return rows.map((r) => r.id);
}

interface OrderLineRow {
    id: string;
    itemId: string;
    warehouseId: string;
    order: BilledOrderLine;
    parts: BilledPart[];
}

async function readOrderLines(db: PrismaTx, tenantId: string, bookId: string, ids: readonly string[]): Promise<OrderLineRow[]> {
    const orders = await db.$queryRawUnsafe<{
        id: string; itemId: string; warehouseId: string; currency: string; netMinor: number; baseQuantity: string; openingDay: string; receivedBefore: string; receivedSince: string;
        lastReceivedOn: string | null; valuedQuantity: string; valuedMinor: string; varianceMinor: string;
    }[]>(
        `SELECT pl."id", pl."itemId", o."warehouseId", o."currency", pl."netMinor", pl."baseQuantity"::text AS "baseQuantity", to_char(w."openingDay", 'YYYY-MM-DD') AS "openingDay",
                COALESCE(j."before", 0)::text AS "receivedBefore", COALESCE(j."since", 0)::text AS "receivedSince", to_char(j."last", 'YYYY-MM-DD') AS "lastReceivedOn",
                COALESCE(v."quantity", 0)::text AS "valuedQuantity", COALESCE(v."minor", 0)::text AS "valuedMinor", COALESCE(d."minor", 0)::text AS "varianceMinor"
           FROM "ErpPurchaseOrderLine" pl
           JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = pl."orderId"
           JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."warehouseId" = o."warehouseId" AND w."bookId" = $2
           JOIN "ErpBook" k ON k."tenantId" = $1 AND k."id" = $2
           LEFT JOIN LATERAL (
                SELECT SUM(x."quantity") FILTER (WHERE x."number" <= w."startAfterNumber") AS "before", SUM(x."quantity") FILTER (WHERE x."number" > w."startAfterNumber") AS "since",
                       MAX((x."at" AT TIME ZONE 'UTC' AT TIME ZONE k."timeZone")::date) FILTER (WHERE x."quantity" > 0) AS "last" FROM (
                    SELECT l."onHandDelta" AS "quantity", m."movementNumber" AS "number", m."occurredAt" AS "at" FROM "ErpStockMovementLine" l
                      JOIN "ErpStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId" WHERE l."tenantId" = $1 AND l."sourceLineId" = pl."id" AND l."kind" = 'RECEIPT'
                    UNION ALL
                    SELECT u."onHandDelta", m."movementNumber", m."occurredAt" FROM "ErpStockMovementLine" l
                      JOIN "ErpStockMovementLine" u ON u."tenantId" = l."tenantId" AND u."reversesLineId" = l."id"
                      JOIN "ErpStockMovement" m ON m."tenantId" = u."tenantId" AND m."id" = u."movementId" WHERE l."tenantId" = $1 AND l."sourceLineId" = pl."id" AND l."kind" = 'RECEIPT') x) j ON true
           LEFT JOIN LATERAL (
                SELECT SUM(e."quantityDelta") AS "quantity",
                       -SUM((SELECT COALESCE(SUM(l."amountMinor"), 0) FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED')) AS "minor"
                  FROM "ErpValueEntry" e LEFT JOIN "ErpValueEntry" was ON was."tenantId" = e."tenantId" AND was."id" = e."undoesEntryId"
                 WHERE e."tenantId" = $1 AND e."purchaseOrderLineId" = pl."id" AND (e."effect" = 'RECEIPT' OR e."effect" = 'UNDO' AND was."effect" = 'RECEIPT')) v ON true
           LEFT JOIN LATERAL (
                SELECT -SUM((SELECT COALESCE(SUM(l."amountMinor"), 0) FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED')) AS "minor" FROM "ErpValueEntry" e
                 WHERE e."tenantId" = $1 AND e."purchaseOrderLineId" = pl."id" AND e."effect" = 'BILL_VARIANCE') d ON true
          WHERE pl."tenantId" = $1 AND pl."id" = ANY($3::text[]) ORDER BY pl."id"`,
        tenantId, bookId, ids,
    );
    // The bill's net in the book's currency is what its own journal put on its expense account.
    const parts = await db.$queryRawUnsafe<{
        matchLineId: string; orderLineId: string; quantity: string; netMinor: number; billNetMinor: number; expenseAccount: string; day: string; reversedOn: string | null;
        entryId: string | null; undone: boolean; bookedMinor: string; clearedMinor: string; before: string;
    }[]>(
        `WITH part AS (${PARTS} AND ml."purchaseOrderLineId" = ANY($3::text[]))
         SELECT p."matchLineId", p."orderLineId", p."quantity"::text AS "quantity", p."netMinor", p."billNetMinor", p."expenseAccount", to_char(p."day", 'YYYY-MM-DD') AS "day",
                to_char(p."reversedOn", 'YYYY-MM-DD') AS "reversedOn", p."entryId", p."undone",
                (SELECT COALESCE(SUM(l."debitMinor" - l."creditMinor"), 0) FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."tenantId" = l."tenantId" AND a."id" = l."accountId" AND a."code" = p."expenseAccount"
                  WHERE l."tenantId" = $1 AND l."journalId" = p."journalId")::text AS "bookedMinor",
                (SELECT COALESCE(SUM(l."amountMinor"), 0) FROM "ErpValueEntryLine" l WHERE l."tenantId" = $1 AND l."entryId" = p."entryId" AND l."accountRole" = 'RECEIVED')::text AS "clearedMinor",
                (SELECT COALESCE(SUM(o."billedNetMinor"), 0) FROM "ErpBillMatchLine" o JOIN "ErpBillMatchLine" me ON me."tenantId" = $1 AND me."id" = p."matchLineId"
                  WHERE o."tenantId" = $1 AND o."matchId" = me."matchId" AND o."lineNo" < me."lineNo")::text AS "before"
           FROM part p ORDER BY p."orderLineId", p."day", p."matchLineId"`,
        tenantId, bookId, ids,
    );
    const byLine = new Map<string, BilledPart[]>();
    for (const p of parts) {
        const list = byLine.get(p.orderLineId) ?? [];
        byLine.set(p.orderLineId, list);
        list.push({
            matchLineId: p.matchLineId, quantity: quantityOf(p.quantity), netMinor: shareOf(Number(p.bookedMinor), Number(p.before), p.netMinor, p.billNetMinor), day: p.day,
            reversedOn: p.reversedOn, expenseAccount: p.expenseAccount, cleared: p.entryId === null ? null : { entryId: p.entryId, amountMinor: Number(p.clearedMinor), undone: p.undone },
        });
    }
    return orders.map((o) => ({
        id: o.id, itemId: o.itemId, warehouseId: o.warehouseId, parts: byLine.get(o.id) ?? [],
        order: {
            currency: o.currency, netMinor: o.netMinor, baseQuantity: quantityOf(o.baseQuantity), openingDay: o.openingDay, receivedBefore: quantityOf(o.receivedBefore),
            receivedSince: quantityOf(o.receivedSince), lastReceivedOn: o.lastReceivedOn, valuedQuantity: quantityOf(o.valuedQuantity), valuedMinor: Number(o.valuedMinor), varianceMinor: Number(o.varianceMinor),
        },
    }));
}

/** A line's part of what its bill put on the books, so that the lines add up to it. */
function shareOf(booked: number, before: number, net: number, billNet: number): number {
    if (billNet === 0) return 0;
    const upTo = (n: number) => {
        const twice = BigInt(2) * BigInt(booked) * BigInt(n) + BigInt(billNet);
        return Number(twice / (BigInt(2) * BigInt(billNet)));
    };
    return upTo(before + net) - upTo(before);
}

/** Where goods that came into a warehouse were moved on to, and whether any are still on the way. */
export async function readMovedGoods(db: PrismaTx, tenantId: string, bookId: string, itemIds: readonly string[]): Promise<{ movedTo(warehouseId: string, itemId: string): string[]; onTheWay: Set<string> }> {
    const rows = await db.$queryRawUnsafe<{ itemId: string; from: string; to: string | null; left: string }[]>(
        `SELECT e."itemId", e."warehouseId" AS "from", t."toWarehouseId" AS "to", SUM(e."quantityDelta" + COALESCE((
                SELECT SUM(a."quantityDelta") FROM "ErpValueEntry" a WHERE a."tenantId" = $1 AND a."transferLineId" = e."transferLineId" AND a."effect" = 'TRANSFER_IN'), 0))::text AS "left"
           FROM (SELECT "itemId", "warehouseId", "transferLineId", SUM("quantityDelta") AS "quantityDelta" FROM "ErpValueEntry"
                  WHERE "tenantId" = $1 AND "bookId" = $2 AND "itemId" = ANY($3::text[]) AND "effect" = 'TRANSFER_OUT' GROUP BY 1, 2, 3) e
           JOIN "ErpStockTransferLine" l ON l."tenantId" = $1 AND l."id" = e."transferLineId" JOIN "ErpStockTransfer" t ON t."tenantId" = $1 AND t."id" = l."transferId"
          GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        tenantId, bookId, itemIds,
    );
    const next = new Map<string, string[]>();
    for (const r of rows) if (r.to) next.set(poolKey(r.from, r.itemId), [...(next.get(poolKey(r.from, r.itemId)) ?? []), r.to]);
    return {
        onTheWay: new Set(rows.filter((r) => quantityOf(r.left) !== ZERO).map((r) => r.itemId)),
        movedTo: (warehouseId, itemId) => {
            const seen = [warehouseId];
            for (let at = 0; at < seen.length; at += 1) for (const to of next.get(poolKey(seen[at], itemId)) ?? []) if (!seen.includes(to)) seen.push(to);
            return seen.slice(1);
        },
    };
}

/** Book what these order lines' bills still owe the stock. */
export async function settleOrderLines(db: PrismaTx, tenantId: string, book: CostingBook, ids: readonly string[]): Promise<{ entries: number; waiting: number }> {
    const rows = await readOrderLines(db, tenantId, book.id, ids);
    const planned = rows.map((row) => ({ row, plan: planOrderLineBills(row.order, row.parts) }));
    const due = planned.filter(({ plan }) => plan.clear.length > 0 || plan.undo.length > 0 || plan.variance !== null);
    let waiting = planned.filter(({ plan }) => plan.waits).length;
    if (due.length === 0) return { entries: 0, waiting };
    const itemIds = [...new Set(due.map(({ row }) => row.itemId))];
    const days = due.flatMap(({ plan }) => [...plan.clear, ...plan.undo, ...(plan.variance ? [plan.variance] : [])].map((x) => x.day)).sort();
    const facts = await loadCostingFacts(db, tenantId, book, { lines: [], itemIds, fromDay: days[0] });
    const moved = await readMovedGoods(db, tenantId, book.id, itemIds);
    const valuing = new StockValuing(facts);
    for (const { row, plan } of due) {
        const known = valuing.poolOf(row.warehouseId, row.itemId) !== null;
        const first = [...plan.clear, ...plan.undo][0]?.day ?? days[0];
        if (!known && policyFor(facts.policies, facts.classOfItem.get(row.itemId) ?? null, first) === null) {
            waiting += 1;
            continue;
        }
        try {
            bookPlan(valuing, row, plan, moved.movedTo(row.warehouseId, row.itemId), moved.onTheWay.has(row.itemId));
        } catch (err) {
            if (!(err instanceof NoOpenMonth)) throw err;
            // Every month from that day on is closed. What was decided before it still stands.
            waiting += 1;
        }
    }
    await storeValuing(db, tenantId, book.id, valuing);
    return { entries: valuing.entries.length, waiting };
}

function bookPlan(valuing: StockValuing, row: OrderLineRow, plan: BillPlan, movedTo: string[], onTheWay: boolean): void {
    const at = { warehouseId: row.warehouseId, itemId: row.itemId };
    for (const c of plan.clear) {
        valuing.valueOnly({
            effect: 'BILL_CLEARING', ...at, occurredDay: c.day, stockMinor: 0, refs: { billMatchLineId: c.matchLineId, purchaseOrderLineId: row.id },
            lines: [{ role: 'RECEIVED', amountMinor: c.amountMinor }, { role: 'OTHER', accountCode: c.expenseAccount, amountMinor: -c.amountMinor }],
        });
    }
    for (const u of plan.undo) {
        valuing.valueOnly({
            effect: 'BILL_UNDONE', ...at, occurredDay: u.day, stockMinor: 0, refs: { billMatchLineId: u.matchLineId, purchaseOrderLineId: row.id, undoesEntryId: u.entryId },
            lines: [{ role: 'RECEIVED', amountMinor: -u.amountMinor }, { role: 'OTHER', accountCode: u.expenseAccount, amountMinor: u.amountMinor }],
        });
    }
    // Goods between warehouses, or behind stock that is not valued, take their price difference once they are.
    if (!plan.variance || onTheWay || valuing.isWaiting(row.warehouseId, row.itemId) || valuing.poolOf(row.warehouseId, row.itemId) === null) return;
    valuing.lateCost({
        effect: 'BILL_VARIANCE', ...at, movedTo, received: row.order.receivedBefore + row.order.receivedSince, amountMinor: plan.variance.amountMinor, occurredDay: plan.variance.day,
        purchaseOrderLineId: row.id, from: { role: 'RECEIVED' }, refs: { billMatchLineId: plan.variance.matchLineId },
    });
}

export interface UnsettledBillLine {
    readonly orderLineId: string;
    readonly orderNumber: number;
    readonly lineNo: number;
}

const UNSETTLED_PAGE = 500;

/**
 * Order lines whose posted bills the next run would book something for, on a
 * day up to `untilDay`. A bill that waits for its goods is not one of them:
 * goods billed and still on their way are an ordinary month's end, and stand
 * on the account for goods received and not billed until they arrive.
 */
export async function readUnsettledBills(db: PrismaTx, tenantId: string, bookId: string, untilDay: string, named: number): Promise<{ lines: UnsettledBillLine[]; count: number }> {
    const due: string[] = [];
    for (let after = ''; ;) {
        const ids = await readOrderLinesToSettle(db, tenantId, bookId, after, UNSETTLED_PAGE); // guardrail-allow: n+1 — whole pages of the order lines a run would look at.
        if (ids.length > 0) due.push(...await dueOf(db, tenantId, bookId, ids, untilDay)); // guardrail-allow: n+1 — the same page, read as one set.
        if (ids.length < UNSETTLED_PAGE) break;
        after = ids[ids.length - 1];
    }
    if (due.length === 0) return { lines: [], count: 0 };
    const lines = await db.erpPurchaseOrderLine.findMany({
        where: { tenantId, id: { in: due } }, orderBy: [{ order: { orderNumber: 'asc' } }, { lineNo: 'asc' }], take: named, select: { id: true, lineNo: true, order: { select: { orderNumber: true } } },
    });
    return { lines: lines.map((l) => ({ orderLineId: l.id, orderNumber: l.order.orderNumber, lineNo: l.lineNo })), count: due.length };
}

/** Of these order lines, the ones a run could book now. The questions are `bookPlan`'s own. */
async function dueOf(db: PrismaTx, tenantId: string, bookId: string, ids: readonly string[], untilDay: string): Promise<string[]> {
    const planned = (await readOrderLines(db, tenantId, bookId, ids)).map((row) => ({ row, plan: planOrderLineBills(row.order, row.parts) }))
        .filter(({ plan }) => [...plan.clear, ...plan.undo, ...(plan.variance ? [plan.variance] : [])].some((x) => x.day <= untilDay));
    if (planned.length === 0) return [];
    const standing = await db.$queryRawUnsafe<{ id: string; pool: boolean; policy: boolean; waiting: boolean }[]>(
        `SELECT pl."id", EXISTS (SELECT 1 FROM "ErpValuePool" p WHERE p."tenantId" = $1 AND p."bookId" = $2 AND p."warehouseId" = o."warehouseId" AND p."itemId" = pl."itemId") AS "pool",
                EXISTS (SELECT 1 FROM "ErpCostPolicy" c WHERE c."tenantId" = $1 AND c."bookId" = $2 AND c."policyStatus" = 'APPROVED'
                          AND (c."costClassId" IS NULL OR c."costClassId" = (SELECT k."costClassId" FROM "ErpItemCostClass" k WHERE k."tenantId" = $1 AND k."itemId" = pl."itemId"))) AS "policy",
                EXISTS (SELECT 1 FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."warehouseId" = o."warehouseId" AND h."itemId" = pl."itemId" AND h."clearedByEntryId" IS NULL) AS "waiting"
           FROM "ErpPurchaseOrderLine" pl JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = pl."orderId" WHERE pl."tenantId" = $1 AND pl."id" = ANY($3::text[])`,
        tenantId, bookId, planned.map(({ row }) => row.id),
    );
    const byId = new Map(standing.map((s) => [s.id, s]));
    const { onTheWay } = await readMovedGoods(db, tenantId, bookId, [...new Set(planned.map(({ row }) => row.itemId))]);
    return planned.flatMap(({ row, plan }) => {
        const s = byId.get(row.id);
        if (!s || (!s.pool && !s.policy)) return [];
        const clears = [...plan.clear, ...plan.undo].some((x) => x.day <= untilDay);
        const varies = plan.variance !== null && plan.variance.day <= untilDay && !s.waiting && !onTheWay.has(row.itemId) && (s.pool || clears);
        return clears || varies ? [row.id] : [];
    });
}
