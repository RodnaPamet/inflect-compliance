/**
 * What the valuing rules read and what they wrote (Inflect Business P26.1).
 *
 * `loadCostingFacts` gathers everything `StockValuing` needs to know about the
 * items it is about to value, in a fixed number of reads whatever the number
 * of lines. `storeValuing` puts down what it decided: pools, entries, layers
 * and their moves, then what still waits. The database works out every running
 * figure again and refuses one that differs. Both run under the book's lock.
 *
 * @module usecases/erp/costing/facts
 */
import { randomUUID } from 'crypto';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { CostLayer, LayerMove, TailDay } from '@/lib/erp/costing/engine';
import type { ErpCostHoldCode, ErpCostMethod, ErpValueEffect, ErpValueRole } from '@/lib/erp/costing/contract';
import {
    sentGoods, type BookedEntry, type CostingFacts, type OrderLineFact, type PoolFact, type StatedCost, type StockLine, type StockValuing, type TransferFact, type WaitingLine,
} from '@/lib/erp/costing/run';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import type { StockMovementKind, StockSourceKind } from '@/lib/erp/stock';

const ZERO = BigInt(0);
/** Rows written by one statement. */
const WRITE_CHUNK = 500;

export interface CostingBook {
    id: string;
    timeZone: string;
}

export interface CostingAsk {
    lines: readonly StockLine[];
    /** Items whose value changes with no goods moving. */
    itemIds?: readonly string[];
    /** The earliest day anything here happened. */
    fromDay?: string;
}

/** Every line's facts, read once. */
export async function loadCostingFacts(db: PrismaTx, tenantId: string, book: CostingBook, ask: CostingAsk): Promise<CostingFacts> {
    const bookId = book.id;
    const itemIds = [...new Set([...ask.lines.map((l) => l.itemId), ...(ask.itemIds ?? [])])];
    const sources = [...new Set(ask.lines.flatMap((l) => (l.sourceLineId === null ? [] : [l.sourceLineId])))];
    const undone = [...new Set(ask.lines.flatMap((l) => (l.reversesLineId === null ? [] : [l.reversesLineId])))];
    const days = [...ask.lines.map((l) => l.occurredDay), ...(ask.fromDay ? [ask.fromDay] : [])].sort();

    const state = await db.erpCostingState.findFirstOrThrow({ where: { tenantId, bookId }, select: { lastEntryNo: true } });
    // guardrail-allow: unbounded — a book's approved policies and months, tens of rows.
    const policies = await db.erpCostPolicy.findMany({
        where: { tenantId, bookId, policyStatus: 'APPROVED' },
        select: {
            id: true, revision: true, costClassId: true, effectiveFrom: true, costMethod: true, inventoryAccount: true, costOfSalesAccount: true, receivedAccount: true,
            gainAccount: true, lossAccount: true, writeDownAccount: true,
        },
    });
    // guardrail-allow: unbounded — a book's months.
    const periods = await db.erpFiscalPeriod.findMany({ where: { tenantId, bookId, currency: 'EUR' }, select: { startsOn: true, endsOn: true, status: true } });
    // guardrail-allow: unbounded — one row for each item named.
    const classes = await db.erpItemCostClass.findMany({ where: { tenantId, itemId: { in: itemIds } }, select: { itemId: true, costClassId: true } });
    // guardrail-allow: unbounded — one row for each item named and warehouse of the book.
    const poolRows = await db.erpValuePool.findMany({ where: { tenantId, bookId, itemId: { in: itemIds } } });
    const poolIds = poolRows.map((p) => p.id);

    const originals = undone.length === 0 ? [] : await db.erpValueEntry.findMany({
        where: { tenantId, movementLineId: { in: undone } },
        select: {
            id: true, movementLineId: true, effect: true, quantityDelta: true, valueDeltaMinor: true, writtenDownDelta: true, purchaseOrderLineId: true, salesOrderLineId: true,
            lines: { select: { accountRole: true, accountCode: true, amountMinor: true }, orderBy: { lineNo: 'asc' } }, moves: { select: moveSelect },
        },
        take: undone.length,
    });
    // guardrail-allow: unbounded — the entries of the transfer lines named.
    const transferred = sources.length === 0 ? [] : await db.erpValueEntry.findMany({
        where: { tenantId, transferLineId: { in: sources }, effect: { in: ['TRANSFER_OUT', 'TRANSFER_IN'] } },
        select: { transferLineId: true, effect: true, quantityDelta: true, valueDeltaMinor: true, occurredDay: true, moves: { select: moveSelect, orderBy: { layer: { layerNo: 'asc' } } } },
        orderBy: { entryNo: 'asc' },
    });
    const named = [...new Set([...originals.flatMap((o) => o.moves.map((m) => m.layerId)), ...transferred.flatMap((t) => t.moves.map((m) => m.layerId))])];
    // guardrail-allow: unbounded — what the pools hold now, and the layers named above.
    const layerRows = await db.erpCostLayer.findMany({
        where: { tenantId, OR: [{ poolId: { in: poolIds }, quantity: { gt: 0 } }, { id: { in: named } }] },
        select: { id: true, poolId: true, layerNo: true, purchaseOrderLineId: true, acquiredDay: true, quantity: true, valueMinor: true }, orderBy: [{ poolId: 'asc' }, { layerNo: 'asc' }],
    });
    const layersOf = new Map<string, CostLayer[]>();
    for (const l of layerRows) push(layersOf, l.poolId, { id: l.id, layerNo: l.layerNo, purchaseOrderLineId: l.purchaseOrderLineId, acquiredDay: dateAsDay(l.acquiredDay), quantity: quantityOf(l.quantity), valueMinor: l.valueMinor });
    const layerById = new Map([...layersOf.values()].flat().map((l) => [l.id, l]));

    const tails = new Map<string, TailDay[]>();
    if (days.length > 0 && poolIds.length > 0) {
        const later = await db.erpValueEntry.groupBy({
            by: ['poolId', 'entryDay'], where: { tenantId, poolId: { in: poolIds }, entryDay: { gte: dayAsDate(days[0]) } },
            _sum: { quantityDelta: true, valueDeltaMinor: true }, orderBy: [{ poolId: 'asc' }, { entryDay: 'asc' }],
        });
        for (const t of later) push(tails, t.poolId, { day: dateAsDay(t.entryDay), quantityDelta: quantityOf(t._sum.quantityDelta ?? '0'), valueDeltaMinor: t._sum.valueDeltaMinor ?? 0 });
    }
    const waiting = await db.erpCostHold.groupBy({ by: ['warehouseId', 'itemId'], where: { tenantId, bookId, itemId: { in: itemIds }, clearedByEntryId: null } });

    return {
        lastEntryNo: state.lastEntryNo,
        policies: policies.map((p) => ({
            id: p.id, revision: p.revision, costClassId: p.costClassId, effectiveFrom: dateAsDay(p.effectiveFrom), method: p.costMethod as ErpCostMethod,
            accounts: { INVENTORY: p.inventoryAccount, COST_OF_SALES: p.costOfSalesAccount, RECEIVED: p.receivedAccount, GAIN: p.gainAccount, LOSS: p.lossAccount, WRITE_DOWN: p.writeDownAccount },
        })),
        classOfItem: new Map(classes.map((c) => [c.itemId, c.costClassId])),
        periods: periods.map((p) => ({ startsOn: dateAsDay(p.startsOn), endsOn: dateAsDay(p.endsOn), open: p.status === 'OPEN' })),
        pools: poolRows.map((p): PoolFact => ({
            id: p.id, warehouseId: p.warehouseId, itemId: p.itemId, policyId: p.policyId, method: p.costMethod as ErpCostMethod, quantity: quantityOf(p.quantity),
            valueMinor: p.valueMinor, writtenDownMinor: p.writtenDownMinor, layerCount: p.layerCount, layers: layersOf.get(p.id) ?? [],
        })),
        tails,
        waitingPools: new Set(waiting.map((w) => `${w.warehouseId}|${w.itemId}`)),
        waitingSources: await loadWaitingSources(db, tenantId, bookId, sources),
        orders: await loadOrders(db, tenantId, sources),
        sales: await loadSales(db, tenantId, sources),
        transfers: transfersOf(transferred, layerById),
        originals: new Map(originals.map((o): [string, BookedEntry] => [o.movementLineId as string, {
            id: o.id, effect: o.effect as ErpValueEffect, quantityDelta: quantityOf(o.quantityDelta), valueDeltaMinor: o.valueDeltaMinor, writtenDownDelta: o.writtenDownDelta,
            purchaseOrderLineId: o.purchaseOrderLineId, salesOrderLineId: o.salesOrderLineId,
            lines: o.lines.map((l) => ({ role: l.accountRole as ErpValueRole, accountCode: l.accountCode, amountMinor: l.amountMinor })), moves: o.moves.map(moveOf),
        }])),
        newId: randomUUID,
    };
}

const moveSelect = { layerId: true, quantityDelta: true, valueDeltaMinor: true } as const;
type MoveRow = { layerId: string; quantityDelta: Parameters<typeof quantityOf>[0]; valueDeltaMinor: number };

function moveOf(m: MoveRow): LayerMove {
    return { layerId: m.layerId, quantityDelta: quantityOf(m.quantityDelta), valueDeltaMinor: m.valueDeltaMinor };
}

function push<T>(into: Map<string, T[]>, key: string, value: T): void {
    const list = into.get(key);
    if (list) list.push(value);
    else into.set(key, [value]);
}

function transfersOf(
    rows: readonly { transferLineId: string | null; effect: string; quantityDelta: MoveRow['quantityDelta']; valueDeltaMinor: number; occurredDay: Date; moves: MoveRow[] }[],
    layers: ReadonlyMap<string, CostLayer>,
): Map<string, TransferFact> {
    const found = new Map<string, TransferFact>();
    for (const row of rows) {
        const fact = found.get(row.transferLineId as string) ?? { goods: [], outQuantity: ZERO, inQuantity: ZERO };
        found.set(row.transferLineId as string, fact);
        const quantityDelta = quantityOf(row.quantityDelta);
        if (row.effect === 'TRANSFER_IN') {
            fact.inQuantity += quantityDelta;
            continue;
        }
        fact.outQuantity -= quantityDelta;
        fact.goods.push(...sentGoods({ quantityDelta, valueDeltaMinor: row.valueDeltaMinor, occurredDay: dateAsDay(row.occurredDay), moves: row.moves.map(moveOf) }, layers));
    }
    return found;
}

/** Order, sales and transfer lines whose goods went out and are not valued yet. A line that undoes another answers what that one answered. */
async function loadWaitingSources(db: PrismaTx, tenantId: string, bookId: string, sources: readonly string[]): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    if (sources.length === 0) return found;
    const rows = await db.$queryRawUnsafe<{ source: string; lineId: string }[]>(
        `SELECT COALESCE(l."sourceLineId", r."sourceLineId") AS "source", l."id" AS "lineId"
           FROM "ErpCostHold" h
           JOIN "ErpStockMovementLine" l ON l."tenantId" = h."tenantId" AND l."id" = h."movementLineId"
           LEFT JOIN "ErpStockMovementLine" r ON r."tenantId" = l."tenantId" AND r."id" = l."reversesLineId"
          WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL AND h."quantity" < 0 AND COALESCE(l."sourceLineId", r."sourceLineId") = ANY($3::text[])`,
        tenantId, bookId, sources,
    );
    for (const row of rows) push(found, row.source, row.lineId);
    return found;
}

/*
 * The reads below look each row up by its own id (`LATERAL … OFFSET 0`) where a plain join would do. A run reads
 * what was written moments ago, and the planner still takes such rows for almost nothing: a plain join may then
 * read the whole workspace again for every row, and never finish a page.
 */
async function loadOrders(db: PrismaTx, tenantId: string, sources: readonly string[]): Promise<Map<string, OrderLineFact>> {
    const found = new Map<string, OrderLineFact>();
    if (sources.length === 0) return found;
    const lines = await db.erpPurchaseOrderLine.findMany({
        where: { tenantId, id: { in: [...sources] } }, select: { id: true, netMinor: true, baseQuantity: true, order: { select: { currency: true } } }, take: sources.length,
    });
    if (lines.length === 0) return found;
    const ids = lines.map((l) => l.id);
    for (const l of lines) found.set(l.id, { currency: l.order.currency, netMinor: l.netMinor, baseQuantity: quantityOf(l.baseQuantity), journal: [], accruedQuantity: ZERO, accruedMinor: 0 });
    const journal = await db.$queryRawUnsafe<{ source: string; movementNumber: number; lineNo: number; quantity: string }[]>(
        `SELECT x."source", (SELECT m."movementNumber" FROM "ErpStockMovement" m WHERE m."tenantId" = $1 AND m."id" = x."movementId") AS "movementNumber", x."lineNo", x."onHandDelta"::text AS "quantity" FROM (
            SELECT l."sourceLineId" AS "source", l."movementId", l."lineNo", l."onHandDelta" FROM "ErpStockMovementLine" l
             WHERE l."tenantId" = $1 AND l."sourceLineId" = ANY($2::text[])
            UNION ALL
            SELECT o."sourceLineId", u."movementId", u."lineNo", u."onHandDelta" FROM "ErpStockMovementLine" o
              JOIN LATERAL (SELECT * FROM "ErpStockMovementLine" b WHERE b."tenantId" = o."tenantId" AND b."reversesLineId" = o."id" AND b."sourceLineId" IS NULL OFFSET 0) u ON true
             WHERE o."tenantId" = $1 AND o."sourceLineId" = ANY($2::text[])
         ) x
         WHERE x."onHandDelta" <> 0`,
        tenantId, ids,
    );
    for (const j of journal) (found.get(j.source) as OrderLineFact).journal.push({ movementNumber: j.movementNumber, lineNo: j.lineNo, quantity: quantityOf(j.quantity) });
    const accrued = await db.$queryRawUnsafe<{ source: string; quantity: string; amount: string }[]>(
        `SELECT e."purchaseOrderLineId" AS "source", SUM(e."quantityDelta")::text AS "quantity",
                COALESCE(-SUM((SELECT SUM(l."amountMinor") FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED')), 0)::text AS "amount"
           FROM "ErpValueEntry" e WHERE e."tenantId" = $1 AND e."purchaseOrderLineId" = ANY($2::text[]) AND e."quantityDelta" <> 0 GROUP BY 1`,
        tenantId, ids,
    );
    for (const a of accrued) Object.assign(found.get(a.source) as OrderLineFact, { accruedQuantity: quantityOf(a.quantity), accruedMinor: Number(a.amount) });
    return found;
}

async function loadSales(db: PrismaTx, tenantId: string, sources: readonly string[]): Promise<Map<string, { quantity: bigint; costMinor: number }>> {
    if (sources.length === 0) return new Map();
    const rows = await db.erpValueEntry.groupBy({
        by: ['salesOrderLineId'], where: { tenantId, salesOrderLineId: { in: [...sources] }, quantityDelta: { not: 0 } }, _sum: { quantityDelta: true, valueDeltaMinor: true },
    });
    return new Map(rows.map((r) => [r.salesOrderLineId as string, { quantity: -quantityOf(r._sum.quantityDelta ?? '0'), costMinor: -(r._sum.valueDeltaMinor ?? 0) || 0 }]));
}

// ─── The stock journal, as lines to value ─────────────────────────────────

interface RawLine {
    lineId: string | null;
    movementNumber: number;
    lineNo: number;
    kind: StockMovementKind;
    sourceKind: StockSourceKind;
    warehouseId: string;
    itemId: string;
    quantity: string;
    occurredDay: string;
    sourceLineId: string | null;
    reversesLineId: string | null;
}

const LINE_COLUMNS = `l."id" AS "lineId", m."movementNumber", l."lineNo", l."kind"::text AS "kind", m."sourceKind"::text AS "sourceKind", l."warehouseId", l."itemId",
    COALESCE(l."sourceLineId", r."sourceLineId") AS "sourceLineId", l."reversesLineId"`;

function lineOf(row: RawLine): StockLine {
    return {
        lineId: row.lineId, movementNumber: row.movementNumber, lineNo: row.lineNo, kind: row.kind, sourceKind: row.sourceKind, warehouseId: row.warehouseId, itemId: row.itemId,
        quantity: quantityOf(row.quantity), occurredDay: row.occurredDay, sourceLineId: row.sourceLineId, reversesLineId: row.reversesLineId,
    };
}

/**
 * The next movements of the book's warehouses, whole ones, up to a number of
 * lines. `through` is how far the journal has been read once they are valued.
 */
export async function readNextStockLines(
    db: PrismaTx, tenantId: string, book: CostingBook, after: number, page: { movements: number; lines: number },
): Promise<{ lines: StockLine[]; through: number; more: boolean }> {
    // The last number first: everything up to it is committed, because a number is given out under a lock.
    const last = (await db.erpStockMovement.aggregate({ where: { tenantId }, _max: { movementNumber: true } }))._max.movementNumber ?? 0;
    if (last <= after) return { lines: [], through: after, more: false };
    const movements = await db.$queryRawUnsafe<{ id: string; movementNumber: number; lineCount: number }[]>(
        `SELECT m."id", m."movementNumber", m."lineCount" FROM "ErpStockMovement" m
           JOIN "ErpWarehouseBook" w ON w."tenantId" = m."tenantId" AND w."warehouseId" = m."warehouseId" AND w."bookId" = $2 AND m."movementNumber" > w."startAfterNumber"
          WHERE m."tenantId" = $1 AND m."movementNumber" > $3 AND m."movementNumber" <= $4 ORDER BY m."movementNumber" LIMIT $5`,
        tenantId, book.id, after, last, page.movements,
    );
    let count = 0;
    const taken = movements.filter((m, i) => {
        count += m.lineCount;
        return i === 0 || count <= page.lines;
    });
    const more = taken.length < movements.length || movements.length === page.movements;
    const through = more ? taken[taken.length - 1].movementNumber : last;
    if (taken.length === 0) return { lines: [], through, more: false };
    const rows = await db.$queryRawUnsafe<RawLine[]>(
        `SELECT ${LINE_COLUMNS}, c."quantity"::text AS "quantity", to_char(m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE $3, 'YYYY-MM-DD') AS "occurredDay"
           FROM "ErpStockMovement" m
           JOIN LATERAL (SELECT * FROM "ErpStockMovementLine" a WHERE a."tenantId" = m."tenantId" AND a."movementId" = m."id" OFFSET 0) l ON true
           JOIN LATERAL (SELECT * FROM "ErpCostEvent" b WHERE b."tenantId" = l."tenantId" AND b."movementLineId" = l."id" OFFSET 0) c ON true
           LEFT JOIN LATERAL (SELECT * FROM "ErpStockMovementLine" d WHERE d."tenantId" = l."tenantId" AND d."id" = l."reversesLineId" OFFSET 0) r ON true
          WHERE m."tenantId" = $1 AND m."id" = ANY($2::text[]) ORDER BY m."movementNumber", l."lineNo"`,
        tenantId, taken.map((m) => m.id), book.timeZone,
    );
    return { lines: rows.map(lineOf), through, more };
}

export type HoldCursor = { movementNumber: number; lineNo: number; id: string };

/** What waits and may be valued now, in order, with what each pool waits behind. A pool whose first line needs a person is left out. */
export async function readWaitingLines(
    db: PrismaTx, tenantId: string, bookId: string, after: HoldCursor | null, limit: number,
): Promise<{ lines: WaitingLine[]; first: Map<string, string>; next: HoldCursor | null }> {
    const rows = await db.$queryRawUnsafe<(RawLine & { holdId: string; holdLineNo: number; code: ErpCostHoldCode; firstId: string; stated: StatedCost | null })[]>(
        `WITH firsts AS (
            SELECT DISTINCT ON (h."warehouseId", h."itemId") h."warehouseId", h."itemId", h."id", h."holdCode", h."statedLineId" FROM "ErpCostHold" h
             WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL ORDER BY h."warehouseId", h."itemId", h."movementNumber", h."lineNo", h."id")
         SELECT h."id" AS "holdId", h."lineNo" AS "holdLineNo", h."holdCode" AS "code", f."id" AS "firstId", h."movementLineId" AS "lineId", h."movementNumber", COALESCE(l."lineNo", h."lineNo") AS "lineNo",
                COALESCE(l."kind"::text, 'OPENING') AS "kind", COALESCE(m."sourceKind"::text, 'ACTIVATION') AS "sourceKind", h."warehouseId", h."itemId",
                h."quantity"::text AS "quantity", to_char(h."occurredDay", 'YYYY-MM-DD') AS "occurredDay", COALESCE(l."sourceLineId", r."sourceLineId") AS "sourceLineId", l."reversesLineId",
                CASE WHEN s."id" IS NOT NULL THEN jsonb_build_object('adjustmentLineId', s."id", 'amountMinor', s."amountMinor", 'otherAccount', a."otherAccount") END AS "stated"
           FROM "ErpCostHold" h
           JOIN firsts f ON f."warehouseId" = h."warehouseId" AND f."itemId" = h."itemId"
           LEFT JOIN "ErpStockMovementLine" l ON l."tenantId" = h."tenantId" AND l."id" = h."movementLineId"
           LEFT JOIN "ErpStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
           LEFT JOIN "ErpStockMovementLine" r ON r."tenantId" = l."tenantId" AND r."id" = l."reversesLineId"
           LEFT JOIN "ErpCostAdjustmentLine" s ON s."tenantId" = h."tenantId" AND s."id" = h."statedLineId"
           LEFT JOIN "ErpCostAdjustment" a ON a."tenantId" = s."tenantId" AND a."id" = s."adjustmentId"
          WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."clearedByEntryId" IS NULL
            AND (f."statedLineId" IS NOT NULL OR f."holdCode" NOT IN ('OPENING_COST', 'COST_UNKNOWN', 'OTHER_CURRENCY'))
            AND (h."movementNumber", h."lineNo", h."id") > ($3::int, $4::int, $5::text)
          ORDER BY h."movementNumber", h."lineNo", h."id" LIMIT $6`,
        tenantId, bookId, after?.movementNumber ?? -1, after?.lineNo ?? 0, after?.id ?? '', limit,
    );
    const last = rows[rows.length - 1];
    return {
        lines: rows.map((row) => ({ ...lineOf(row), holdId: row.holdId, code: row.code, stated: row.stated })),
        first: new Map(rows.map((row) => [`${row.warehouseId}|${row.itemId}`, row.firstId])),
        next: rows.length === limit && last ? { movementNumber: last.movementNumber, lineNo: last.holdLineNo, id: last.holdId } : null,
    };
}

// ─── Writing it down ──────────────────────────────────────────────────────

async function inChunks<T>(rows: readonly T[], write: (chunk: T[]) => Promise<unknown>): Promise<void> {
    for (let at = 0; at < rows.length; at += WRITE_CHUNK) await write(rows.slice(at, at + WRITE_CHUNK));
}

/** Store what a run decided, in the order the database checks it in. */
export async function storeValuing(db: PrismaTx, tenantId: string, bookId: string, valuing: StockValuing): Promise<void> {
    // A connection keeps the plans it made while these tables were small: the checks behind each row (a foreign
    // key, a trigger) then read every entry of the workspace instead of one, and a long month never ends.
    await db.$executeRawUnsafe('DISCARD PLANS');
    await inChunks(valuing.newPools, (chunk) => db.erpValuePool.createMany({
        data: chunk.map((p) => ({ id: p.id, tenantId, bookId, warehouseId: p.warehouseId, itemId: p.itemId, policyId: p.policyId, costMethod: p.method })),
    }));
    await inChunks(valuing.entries, (chunk) => db.erpValueEntry.createMany({
        data: chunk.map((e) => ({
            id: e.id, tenantId, bookId, entryNo: e.entryNo, poolId: e.poolId, warehouseId: e.warehouseId, itemId: e.itemId, policyId: e.policyId, effect: e.effect,
            quantityDelta: formatQuantity(e.quantityDelta), valueDeltaMinor: e.valueDeltaMinor, writtenDownDelta: e.writtenDownDelta, quantityAfter: '0', valueAfterMinor: 0,
            entryDay: dayAsDate(e.entryDay), occurredDay: dayAsDate(e.occurredDay), late: e.entryDay > e.occurredDay, movementLineId: e.movementLineId, movementNumber: e.movementNumber,
            undoesEntryId: e.undoesEntryId, purchaseOrderLineId: e.purchaseOrderLineId, salesOrderLineId: e.salesOrderLineId, transferLineId: e.transferLineId,
            billMatchLineId: e.billMatchLineId, adjustmentLineId: e.adjustmentLineId,
        })),
    }));
    const layers = valuing.entries.flatMap((e) => e.created.map((l) => ({
        id: l.id, tenantId, poolId: e.poolId, layerNo: l.layerNo, originEntryId: e.id, purchaseOrderLineId: l.purchaseOrderLineId, acquiredDay: dayAsDate(l.acquiredDay),
    })));
    await inChunks(layers, (chunk) => db.erpCostLayer.createMany({ data: chunk }));
    const moves = valuing.entries.flatMap((e) => e.moves.map((m) => ({ tenantId, layerId: m.layerId, entryId: e.id, quantityDelta: formatQuantity(m.quantityDelta), valueDeltaMinor: m.valueDeltaMinor })));
    await inChunks(moves, (chunk) => db.erpCostLayerMove.createMany({ data: chunk }));
    const lines = valuing.entries.flatMap((e) => e.lines.map((l, i) => ({ tenantId, entryId: e.id, lineNo: i + 1, accountRole: l.role, accountCode: l.accountCode, amountMinor: l.amountMinor })));
    await inChunks(lines, (chunk) => db.erpValueEntryLine.createMany({ data: chunk }));

    await inChunks(valuing.holds, (chunk) => db.erpCostHold.createMany({
        data: chunk.map(({ line, code }) => ({
            tenantId, bookId, warehouseId: line.warehouseId, itemId: line.itemId, movementLineId: line.lineId, movementNumber: line.movementNumber, lineNo: line.lineNo,
            quantity: formatQuantity(line.quantity), occurredDay: dayAsDate(line.occurredDay), holdCode: code,
        })),
    }));
    await inChunks(valuing.recoded, (chunk) => db.$executeRawUnsafe(
        'UPDATE "ErpCostHold" h SET "holdCode" = x.code FROM unnest($2::text[], $3::text[]) AS x(id, code) WHERE h."tenantId" = $1 AND h."id" = x.id',
        tenantId, chunk.map((r) => r.holdId), chunk.map((r) => r.code),
    ));
    await inChunks(valuing.cleared, (chunk) => db.$executeRawUnsafe(
        'UPDATE "ErpCostHold" h SET "clearedByEntryId" = x.entry FROM unnest($2::text[], $3::text[]) AS x(id, entry) WHERE h."tenantId" = $1 AND h."id" = x.id',
        tenantId, chunk.map((c) => c.holdId), chunk.map((c) => c.entryId),
    ));
}
