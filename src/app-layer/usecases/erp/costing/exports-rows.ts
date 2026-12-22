/**
 * One page of rows of one file of a stock export (Inflect Business P26.3),
 * read as the books stood at the entry the export is pinned to.
 *
 * Every query reads value entries up to that number and booked by the
 * period's last day, and value entries are only ever added, so a page read
 * tomorrow is the page read today.
 *
 * @module usecases/erp/costing/exports-rows
 */
import type { PrismaTx } from '@/lib/db-context';
import { minorAsText } from '@/lib/erp/ledger';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { salesOrderLabel } from '@/lib/erp/sales-orders';
import { stockTransferLabel } from '@/lib/erp/stock-transfers';
import {
    allocatedNet, dayAfter, momentText, movementKindOf, paddedPrice, purchaseCostBasis, unitCostText,
    type StockExportKind,
} from '@/lib/erp/costing/export/contract';
import { COSTING_CURRENCY } from './support';

export interface ExportScope {
    tenantId: string;
    bookId: string;
    startsOn: string;
    endsOn: string;
    throughEntryNo: number;
    timeZone: string;
    /** The export's warehouses in the order of their codes. */
    warehouses: readonly { id: string; code: string }[];
}
/** Where a file's next page starts: a value entry's number, or for stock a warehouse and an item code. */
export interface ExportCursor { entryNo: number; warehouse: number; sku: string }
export const EXPORT_START: ExportCursor = { entryNo: 0, warehouse: 0, sku: '' };
export interface ExportPage { rows: string[][]; next: ExportCursor; more: boolean }

const ZERO = BigInt(0);
const movementRef = (movementNumber: number, lineNo: number): string => `MV-${movementNumber}-${lineNo}`;
/** A value entry with no goods moving is named by itself. */
const entryRef = (e: { entryNo: number; movementNumber: number | null; lineNo: number | null }): string =>
    (e.movementNumber !== null && e.lineNo !== null ? movementRef(e.movementNumber, e.lineNo) : `VE-${e.entryNo}`);
export const supplierRef = (supplierNumber: number): string => `SUP-${String(supplierNumber).padStart(4, '0')}`;
export const journalRef = (journalNumber: number): string => `J-${journalNumber}`;
const orderLineRef = (label: string, lineNo: number): string => `${label}/${lineNo}`;

export async function readExportPage(db: PrismaTx, scope: ExportScope, kind: StockExportKind, from: ExportCursor, limit: number): Promise<ExportPage> {
    switch (kind) {
        case 'stock': return stockPage(db, scope, from, limit);
        case 'movements': return movementsPage(db, scope, from, limit);
        case 'sales': return salesPage(db, scope, from, limit);
        case 'purchase-costs': return purchasesPage(db, scope, from, limit);
        case 'prices': return pricesPage(db, scope, from, limit);
    }
}

function byEntry<T extends { entryNo: number }>(found: readonly T[], limit: number, from: ExportCursor, row: (r: T) => string[]): ExportPage {
    return { rows: found.map(row), next: { ...from, entryNo: found.at(-1)?.entryNo ?? from.entryNo }, more: found.length === limit };
}

// ─── Stock ────────────────────────────────────────────────────────────────

interface StockRow { sku: string; itemLabel: string; unitCode: string; openingQty: string; openingMinor: string; closingQty: string; closingMinor: string; moved: boolean }

/** Every item valued in one warehouse by the period's end. One that was empty throughout is left out. */
async function stockPage(db: PrismaTx, s: ExportScope, from: ExportCursor, limit: number): Promise<ExportPage> {
    const warehouse = s.warehouses[from.warehouse];
    const found = await db.$queryRawUnsafe<StockRow[]>(
        `SELECT i."sku", i."itemLabel", u."unitCode", COALESCE(t."openingQty", 0)::text AS "openingQty", COALESCE(t."openingMinor", 0)::text AS "openingMinor",
                COALESCE(t."closingQty", 0)::text AS "closingQty", COALESCE(t."closingMinor", 0)::text AS "closingMinor", COALESCE(t."moved", false) AS "moved"
           FROM "ErpItem" i
           JOIN "ErpValuePool" p ON p."tenantId" = i."tenantId" AND p."bookId" = $2 AND p."warehouseId" = $3 AND p."itemId" = i."id"
           JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
           CROSS JOIN LATERAL (
             SELECT SUM(e."quantityDelta") FILTER (WHERE e."entryDay" < $4::date) AS "openingQty", SUM(e."valueDeltaMinor") FILTER (WHERE e."entryDay" < $4::date) AS "openingMinor",
                    SUM(e."quantityDelta") AS "closingQty", SUM(e."valueDeltaMinor") AS "closingMinor", bool_or(e."entryDay" >= $4::date) AS "moved"
               FROM "ErpValueEntry" e WHERE e."tenantId" = $1 AND e."poolId" = p."id" AND e."entryNo" <= $6 AND e."entryDay" <= $5::date
           ) t
          WHERE i."tenantId" = $1 AND i."sku" > $7 ORDER BY i."sku" LIMIT $8`,
        s.tenantId, s.bookId, warehouse.id, s.startsOn, s.endsOn, s.throughEntryNo, from.sku, limit,
    );
    const rows = found
        .filter((r) => r.moved || quantityOf(r.openingQty) !== ZERO || r.openingMinor !== '0')
        .map((r) => {
            const closing = quantityOf(r.closingQty);
            const worth = BigInt(r.closingMinor);
            // Stock is valued by item and warehouse, never by lot, so the lot stays empty.
            return [
                warehouse.code, r.sku, r.unitCode, COSTING_CURRENCY, s.endsOn, r.itemLabel, '', formatQuantity(quantityOf(r.openingQty)), formatQuantity(closing),
                unitCostText(worth, closing), minorAsText(worth), minorAsText(BigInt(r.openingMinor)),
            ];
        });
    const more = found.length === limit;
    const next = more ? { ...from, sku: found[found.length - 1].sku } : { ...from, warehouse: from.warehouse + 1, sku: '' };
    return { rows, next, more: more || next.warehouse < s.warehouses.length };
}

// ─── What every other file starts from ────────────────────────────────────

/** A page of value entries: $1 tenant, $2 book, $3 warehouses, $4 first day, $5 last day, $6 pinned entry, $7 after, $8 limit. */
const entryPage = (where: string, fromStart = false): string => `
    WITH page AS (
      SELECT e.* FROM "ErpValueEntry" e
       WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."entryNo" > $7 AND e."entryNo" <= $6 AND e."warehouseId" = ANY($3::text[])
         AND e."entryDay" <= $5::date AND ${fromStart ? '$4::date IS NOT NULL' : 'e."entryDay" >= $4::date'} AND (${where})
       ORDER BY e."entryNo" LIMIT $8
    )`;
const ENTRY_NAMES = `
      JOIN "ErpWarehouseBook" w ON w."tenantId" = e."tenantId" AND w."warehouseId" = e."warehouseId"
      JOIN "ErpItem" i ON i."tenantId" = e."tenantId" AND i."id" = e."itemId"
      JOIN "ErpUnit" n ON n."tenantId" = i."tenantId" AND n."id" = i."unitId"
      LEFT JOIN "ErpStockMovementLine" l ON l."tenantId" = e."tenantId" AND l."id" = e."movementLineId"`;
const ENTRY_JOURNAL = `
      LEFT JOIN "ErpValueBatch" b ON b."tenantId" = e."tenantId" AND b."id" = e."batchId"
      LEFT JOIN "ErpJournal" j ON j."tenantId" = b."tenantId" AND j."id" = b."journalId"`;
const day = (column: string): string => `to_char(${column}, 'YYYY-MM-DD')`;

const entryParams = (s: ExportScope, from: ExportCursor, limit: number) =>
    [s.tenantId, s.bookId, s.warehouses.map((w) => w.id), s.startsOn, s.endsOn, s.throughEntryNo, from.entryNo, limit] as const;

interface EntryRow {
    entryNo: number; effect: string; quantity: string; valueMinor: number; entryDay: string; occurredDay: string;
    warehouse: string; sku: string; unitCode: string; movementNumber: number | null; lineNo: number | null;
}
const ENTRY_COLUMNS = `e."entryNo", e."effect", e."quantityDelta"::text AS "quantity", e."valueDeltaMinor" AS "valueMinor", ${day('e."entryDay"')} AS "entryDay", ${day('e."occurredDay"')} AS "occurredDay",
      w."warehouseCode" AS "warehouse", i."sku", n."unitCode", e."movementNumber", l."lineNo"`;
const itemCells = (r: Pick<EntryRow, 'warehouse' | 'sku' | 'unitCode'>): string[] => [r.warehouse, r.sku, r.unitCode, COSTING_CURRENCY];

// ─── Movements ────────────────────────────────────────────────────────────

interface MovementRow extends EntryRow {
    late: boolean; happenedAt: string | null; happenedOffset: number; recordedAt: string; recordedOffset: number; journalNumber: number | null;
    undoneEntryNo: number | null; undoneMovementNumber: number | null; undoneLineNo: number | null;
    salesNumber: number | null; salesLineNo: number | null; purchaseNumber: number | null; purchaseLineNo: number | null; transferNumber: number | null; transferLineNo: number | null;
}

async function movementsPage(db: PrismaTx, s: ExportScope, from: ExportCursor, limit: number): Promise<ExportPage> {
    // A stored time is UTC. Its distance from the book's own clock is what the two read apart.
    const local = (column: string) => `(${column} AT TIME ZONE 'UTC' AT TIME ZONE $9)`;
    const found = await db.$queryRawUnsafe<MovementRow[]>(
        `${entryPage('true')}
         SELECT ${ENTRY_COLUMNS}, e."late", j."number" AS "journalNumber",
                to_char(${local('m."occurredAt"')}, 'YYYY-MM-DD"T"HH24:MI:SS') AS "happenedAt", COALESCE(EXTRACT(EPOCH FROM ${local('m."occurredAt"')} - m."occurredAt") / 60, 0)::int AS "happenedOffset",
                to_char(${local('COALESCE(m."recordedAt", e."createdAt")')}, 'YYYY-MM-DD"T"HH24:MI:SS') AS "recordedAt",
                (EXTRACT(EPOCH FROM ${local('COALESCE(m."recordedAt", e."createdAt")')} - COALESCE(m."recordedAt", e."createdAt")) / 60)::int AS "recordedOffset",
                x."entryNo" AS "undoneEntryNo", x."movementNumber" AS "undoneMovementNumber", xl."lineNo" AS "undoneLineNo",
                so."orderNumber" AS "salesNumber", sl."lineNo" AS "salesLineNo", po."orderNumber" AS "purchaseNumber", pl."lineNo" AS "purchaseLineNo",
                tr."transferNumber", tl."lineNo" AS "transferLineNo"
           FROM page e ${ENTRY_NAMES} ${ENTRY_JOURNAL}
           LEFT JOIN "ErpStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
           LEFT JOIN "ErpValueEntry" x ON x."tenantId" = e."tenantId" AND x."id" = e."undoesEntryId"
           LEFT JOIN "ErpStockMovementLine" xl ON xl."tenantId" = x."tenantId" AND xl."id" = x."movementLineId"
           LEFT JOIN "ErpSalesOrderLine" sl ON sl."tenantId" = e."tenantId" AND sl."id" = e."salesOrderLineId"
           LEFT JOIN "ErpSalesOrder" so ON so."tenantId" = sl."tenantId" AND so."id" = sl."orderId"
           LEFT JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = e."tenantId" AND pl."id" = e."purchaseOrderLineId"
           LEFT JOIN "ErpPurchaseOrder" po ON po."tenantId" = pl."tenantId" AND po."id" = pl."orderId"
           LEFT JOIN "ErpStockTransferLine" tl ON tl."tenantId" = e."tenantId" AND tl."id" = e."transferLineId"
           LEFT JOIN "ErpStockTransfer" tr ON tr."tenantId" = tl."tenantId" AND tr."id" = tl."transferId"
          ORDER BY e."entryNo"`,
        ...entryParams(s, from, limit), s.timeZone,
    );
    return byEntry(found, limit, from, (r) => {
        const source = r.salesNumber !== null ? orderLineRef(salesOrderLabel(r.salesNumber), r.salesLineNo as number)
            : r.purchaseNumber !== null ? orderLineRef(purchaseOrderLabel(r.purchaseNumber), r.purchaseLineNo as number)
            : r.transferNumber !== null ? orderLineRef(stockTransferLabel(r.transferNumber), r.transferLineNo as number) : '';
        return [
            ...itemCells(r), entryRef(r), r.happenedAt === null ? r.occurredDay : momentText(r.happenedAt, r.happenedOffset), momentText(r.recordedAt, r.recordedOffset),
            movementKindOf(r.effect), formatQuantity(quantityOf(r.quantity)), source,
            r.undoneEntryNo === null ? '' : entryRef({ entryNo: r.undoneEntryNo, movementNumber: r.undoneMovementNumber, lineNo: r.undoneLineNo }),
            r.journalNumber === null ? '' : journalRef(r.journalNumber), minorAsText(r.valueMinor), r.entryDay, r.late ? 'yes' : 'no', String(r.entryNo),
        ];
    });
}

// ─── Sales ────────────────────────────────────────────────────────────────

interface SaleRow extends EntryRow {
    costMinor: string; journalNumber: number | null; orderNumber: number | null; orderLineNo: number | null; netMinor: number | null; lineQuantity: string | null; delivered: string;
}
const COST_OF_SALES = `(SELECT COALESCE(SUM(c."amountMinor"), 0) FROM "ErpValueEntryLine" c WHERE c."tenantId" = e."tenantId" AND c."entryId" = e."id" AND c."accountRole" = 'COST_OF_SALES')`;

/**
 * One row for each delivery or return of an order line, with the part of the
 * line's net that delivery carries, so a line sent in three goes is never
 * counted three times. What a later cost did to goods already sold is a row
 * with no units and no revenue: with it the cost is the ledger's own.
 */
async function salesPage(db: PrismaTx, s: ExportScope, from: ExportCursor, limit: number): Promise<ExportPage> {
    const found = await db.$queryRawUnsafe<SaleRow[]>(
        `${entryPage(`(e."salesOrderLineId" IS NOT NULL AND e."quantityDelta" <> 0) OR ${COST_OF_SALES} <> 0`)}
         SELECT ${ENTRY_COLUMNS}, ${COST_OF_SALES}::text AS "costMinor", j."number" AS "journalNumber", so."orderNumber", sl."lineNo" AS "orderLineNo", sl."netMinor", sl."baseQuantity"::text AS "lineQuantity",
                COALESCE((SELECT -SUM(d."quantityDelta") FROM "ErpValueEntry" d WHERE d."tenantId" = e."tenantId" AND d."salesOrderLineId" = e."salesOrderLineId" AND d."entryNo" <= e."entryNo"), 0)::text AS "delivered"
           FROM page e ${ENTRY_NAMES} ${ENTRY_JOURNAL}
           LEFT JOIN "ErpSalesOrderLine" sl ON sl."tenantId" = e."tenantId" AND sl."id" = e."salesOrderLineId"
           LEFT JOIN "ErpSalesOrder" so ON so."tenantId" = sl."tenantId" AND so."id" = sl."orderId"
          ORDER BY e."entryNo"`,
        ...entryParams(s, from, limit),
    );
    return byEntry(found, limit, from, (r) => {
        const sold = r.orderNumber === null ? ZERO : -quantityOf(r.quantity);
        const net = r.orderNumber === null ? ZERO : allocatedNet(BigInt(r.netMinor as number), quantityOf(r.lineQuantity as string), quantityOf(r.delivered), sold);
        return [
            ...itemCells(r), r.orderNumber === null ? '' : orderLineRef(salesOrderLabel(r.orderNumber), r.orderLineNo as number), r.entryDay, formatQuantity(sold), minorAsText(net),
            minorAsText(BigInt(r.costMinor)), entryRef(r), formatQuantity(sold), r.journalNumber === null ? '' : journalRef(r.journalNumber), String(r.entryNo),
        ];
    });
}

// ─── Purchase costs ───────────────────────────────────────────────────────

interface PurchaseRow extends EntryRow { undoneEffect: string | null; costMinor: string; supplierNumber: number | null; before: boolean }
const PURCHASE_EFFECTS = `'OPENING', 'RECEIPT', 'SUPPLIER_RETURN', 'BILL_VARIANCE', 'BILL_UNDONE', 'LANDED_COST'`;

/**
 * What the goods cost to buy, from the day the warehouse joined the books:
 * openings, receipts, goods sent back, and what bills and late costs changed.
 * A late cost counts in full here, the part of it on goods sold already too.
 */
async function purchasesPage(db: PrismaTx, s: ExportScope, from: ExportCursor, limit: number): Promise<ExportPage> {
    const undone = `(SELECT x."effect" FROM "ErpValueEntry" x WHERE x."tenantId" = e."tenantId" AND x."id" = e."undoesEntryId")`;
    const found = await db.$queryRawUnsafe<PurchaseRow[]>(
        `${entryPage(`e."effect" IN (${PURCHASE_EFFECTS}) OR (e."effect" = 'UNDO' AND ${undone} IN (${PURCHASE_EFFECTS}))`, true)}
         SELECT ${ENTRY_COLUMNS}, ${undone} AS "undoneEffect", e."entryDay" < $4::date AS "before", sp."supplierNumber",
                (e."valueDeltaMinor" + CASE WHEN e."quantityDelta" = 0 THEN ${COST_OF_SALES} ELSE 0 END)::text AS "costMinor"
           FROM page e ${ENTRY_NAMES}
           LEFT JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = e."tenantId" AND pl."id" = e."purchaseOrderLineId"
           LEFT JOIN "ErpPurchaseOrder" po ON po."tenantId" = pl."tenantId" AND po."id" = pl."orderId"
           LEFT JOIN "ErpSupplier" sp ON sp."tenantId" = po."tenantId" AND sp."id" = po."supplierId"
          ORDER BY e."entryNo"`,
        ...entryParams(s, from, limit),
    );
    return byEntry(found, limit, from, (r) => {
        const quantity = quantityOf(r.quantity);
        const cost = BigInt(r.costMinor);
        return [
            ...itemCells(r), entryRef(r), r.occurredDay, r.supplierNumber === null ? '' : supplierRef(r.supplierNumber), formatQuantity(quantity), unitCostText(cost, quantity),
            purchaseCostBasis(r.effect, r.undoneEffect, r.before), minorAsText(cost), String(r.entryNo),
        ];
    });
}

// ─── Prices ───────────────────────────────────────────────────────────────

interface PriceRow { entryNo: number; warehouse: string; sku: string; unitCode: string; orderNumber: number; orderLineNo: number; orderedDay: string; unitPrice: string }

/** The price agreed on each order line the period delivered or took back, once for each warehouse that did. */
async function pricesPage(db: PrismaTx, s: ExportScope, from: ExportCursor, limit: number): Promise<ExportPage> {
    const found = await db.$queryRawUnsafe<PriceRow[]>(
        `${entryPage(`e."salesOrderLineId" IS NOT NULL AND e."quantityDelta" <> 0 AND NOT EXISTS (
             SELECT 1 FROM "ErpValueEntry" f WHERE f."tenantId" = e."tenantId" AND f."salesOrderLineId" = e."salesOrderLineId" AND f."warehouseId" = e."warehouseId"
                AND f."quantityDelta" <> 0 AND f."entryDay" >= $4::date AND f."entryDay" <= $5::date AND f."entryNo" < e."entryNo")`)}
         SELECT e."entryNo", w."warehouseCode" AS "warehouse", i."sku", sl."unitCode", so."orderNumber", sl."lineNo" AS "orderLineNo", ${day('so."orderedDay"')} AS "orderedDay", sl."unitPrice"
           FROM page e ${ENTRY_NAMES}
           JOIN "ErpSalesOrderLine" sl ON sl."tenantId" = e."tenantId" AND sl."id" = e."salesOrderLineId"
           JOIN "ErpSalesOrder" so ON so."tenantId" = sl."tenantId" AND so."id" = sl."orderId"
          ORDER BY e."entryNo"`,
        ...entryParams(s, from, limit),
    );
    const end = dayAfter(s.endsOn);
    return byEntry(found, limit, from, (r) => [...itemCells(r), orderLineRef(salesOrderLabel(r.orderNumber), r.orderLineNo), r.orderedDay, end, paddedPrice(r.unitPrice)]);
}
