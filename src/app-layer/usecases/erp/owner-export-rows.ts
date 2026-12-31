/**
 * How many rows stand under the records of a page of ERP's owner export (#6956).
 *
 * A record goes out with everything entered under it: a journal with its lines, a declaration
 * with its people. Two hundred records are a small page until each has a thousand lines, and
 * a page that outlives its transaction fails in the same place every time. So the export
 * counts first and ends a page where `ROWS_UNDER` is reached (`owner-export.ts`).
 *
 * Counted by the parents' ids. A relation's `_count` would do it in one query, but Prisma
 * counts the whole child table for it, every workspace's rows with ours.
 *
 * `tests/guards/erp-export-covers-the-schema.test.ts` holds that whatever the export reads
 * under a record is counted here, or named there with why it stays small.
 */
import type { PrismaTx } from '@/lib/db-context';

/** Of `ids`, how many rows each has under it. */
type Under = (db: PrismaTx, tenantId: string, ids: string[]) => Promise<ReadonlyArray<readonly [id: string, rows: number]>>;

const ledgerLines: Under = async (db, tenantId, ids) =>
    (await db.erpJournalLine.groupBy({ by: ['journalId'], where: { tenantId, journalId: { in: ids } }, _count: true })).map((g) => [g.journalId, g._count]);
const itemTerms: Under = async (db, tenantId, ids) =>
    (await db.erpSupplierItemTerm.groupBy({ by: ['supplierId'], where: { tenantId, supplierId: { in: ids } }, _count: true })).map((g) => [g.supplierId, g._count]);
const salesLines: Under = async (db, tenantId, ids) =>
    (await db.erpSalesOrderLine.groupBy({ by: ['orderId'], where: { tenantId, orderId: { in: ids } }, _count: true })).map((g) => [g.orderId, g._count]);
const deliveries: Under = async (db, tenantId, ids) =>
    (await db.erpDeliveryOutcome.groupBy({ by: ['orderId'], where: { tenantId, orderId: { in: ids } }, _count: true })).map((g) => [g.orderId, g._count]);
const purchaseLines: Under = async (db, tenantId, ids) =>
    (await db.erpPurchaseOrderLine.groupBy({ by: ['orderId'], where: { tenantId, orderId: { in: ids } }, _count: true })).map((g) => [g.orderId, g._count]);
const matchLines: Under = async (db, tenantId, ids) =>
    (await db.erpBillMatchLine.groupBy({ by: ['matchId'], where: { tenantId, matchId: { in: ids } }, _count: true })).map((g) => [g.matchId, g._count]);
const bins: Under = async (db, tenantId, ids) =>
    (await db.erpBin.groupBy({ by: ['warehouseId'], where: { tenantId, warehouseId: { in: ids } }, _count: true })).map((g) => [g.warehouseId, g._count]);
const movementLines: Under = async (db, tenantId, ids) =>
    (await db.erpStockMovementLine.groupBy({ by: ['movementId'], where: { tenantId, movementId: { in: ids } }, _count: true })).map((g) => [g.movementId, g._count]);
const transferLines: Under = async (db, tenantId, ids) =>
    (await db.erpStockTransferLine.groupBy({ by: ['transferId'], where: { tenantId, transferId: { in: ids } }, _count: true })).map((g) => [g.transferId, g._count]);
const exceptions: Under = async (db, tenantId, ids) =>
    (await db.erpStockException.groupBy({ by: ['transferId'], where: { tenantId, transferId: { in: ids } }, _count: true })).map((g) => [g.transferId, g._count]);
const layerMoves: Under = async (db, tenantId, ids) =>
    (await db.erpCostLayerMove.groupBy({ by: ['entryId'], where: { tenantId, entryId: { in: ids } }, _count: true })).map((g) => [g.entryId, g._count]);
const adjustedLines: Under = async (db, tenantId, ids) =>
    (await db.erpCostAdjustmentLine.groupBy({ by: ['adjustmentId'], where: { tenantId, adjustmentId: { in: ids } }, _count: true })).map((g) => [g.adjustmentId, g._count]);
const schedules: Under = async (db, tenantId, ids) =>
    (await db.fixedAssetSchedule.groupBy({ by: ['assetId'], where: { tenantId, assetId: { in: ids } }, _count: true })).map((g) => [g.assetId, g._count]);
const depreciationLines: Under = async (db, tenantId, ids) =>
    (await db.erpDepreciationLine.groupBy({ by: ['runId'], where: { tenantId, runId: { in: ids } }, _count: true })).map((g) => [g.runId, g._count]);
const matchedMovements: Under = async (db, tenantId, ids) =>
    (await db.erpBankMatchMovement.groupBy({ by: ['matchId'], where: { tenantId, matchId: { in: ids } }, _count: true })).map((g) => [g.matchId, g._count]);
const matchedTargets: Under = async (db, tenantId, ids) =>
    (await db.erpBankMatchTarget.groupBy({ by: ['matchId'], where: { tenantId, matchId: { in: ids } }, _count: true })).map((g) => [g.matchId, g._count]);
const instructions: Under = async (db, tenantId, ids) =>
    (await db.erpPaymentInstruction.groupBy({ by: ['batchId'], where: { tenantId, batchId: { in: ids } }, _count: true })).map((g) => [g.batchId, g._count]);
const leave: Under = async (db, tenantId, ids) =>
    (await db.erpLeaveEntry.groupBy({ by: ['employmentId'], where: { tenantId, employmentId: { in: ids } }, _count: true })).map((g) => [g.employmentId, g._count]);
const monthLines: Under = async (db, tenantId, ids) =>
    (await db.erpTimeMonthLine.groupBy({ by: ['approvalId'], where: { tenantId, approvalId: { in: ids } }, _count: true })).map((g) => [g.approvalId, g._count]);
const declared: Under = async (db, tenantId, ids) =>
    (await db.erpDeclarationRecord.groupBy({ by: ['declarationId'], where: { tenantId, declarationId: { in: ids } }, _count: true })).map((g) => [g.declarationId, g._count]);

/** By the sort of record. */
export const ROWS_OF = {
    supplier: [itemTerms],
    journal: [ledgerLines],
    'sales-order': [salesLines, deliveries],
    'purchase-order': [purchaseLines],
    'bill-match': [matchLines],
    warehouse: [bins],
    'stock-movement': [movementLines],
    'stock-transfer': [transferLines, exceptions],
    'value-entry': [layerMoves],
    'cost-adjustment': [adjustedLines],
    'fixed-asset': [schedules],
    'depreciation-run': [depreciationLines],
    'bank-match': [matchedMovements, matchedTargets],
    'payment-batch': [instructions],
    employment: [leave],
    'time-month': [monthLines],
    declaration: [declared],
} as const satisfies Readonly<Record<string, readonly Under[]>>;

/** The rows under the records of one page. One record alone goes out with all of its own. */
export const ROWS_UNDER = 5_000;

/** How many of `parents`, in their order, fit in one page. */
export async function parentsThatFit(
    db: PrismaTx,
    tenantId: string,
    record: keyof typeof ROWS_OF,
    parents: readonly { readonly id: string }[],
    most: number = ROWS_UNDER,
): Promise<number> {
    const ids = parents.map((p) => p.id);
    const rows = new Map<string, number>();
    for (const count of ROWS_OF[record]) for (const [id, n] of await count(db, tenantId, ids)) rows.set(id, (rows.get(id) ?? 0) + n);
    return fitting(ids.map((id) => rows.get(id) ?? 0), most);
}

/** How many of `sizes`, from the first, stay within `most` together; one at least. */
export function fitting(sizes: readonly number[], most: number): number {
    let sum = 0;
    let fit = 0;
    for (const size of sizes) {
        sum += size;
        if (fit > 0 && sum > most) break;
        fit += 1;
    }
    return Math.max(fit, 1);
}
