/**
 * Transfers and their exceptions as rows and as answers (Inflect Business
 * P25.2b): what `stock-transfers.ts` and `stock-exceptions.ts` share. Nothing
 * here writes.
 *
 * @module usecases/erp/stock-transfer-records
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { transferLineBreakdown } from '@/lib/erp/stock-transfers';
import { ERP_STOCK_LINES_MAX } from './stock-journal';
import { holdsErpInventoryKey, isErpPerson, isErpRecordId } from './policy';

/** Every line may be reported missing and resolved more than once in parts. */
const EXCEPTIONS_MAX = 5000;
const MOVEMENTS_MAX = 5000;

export const TRANSFER_SELECT = {
    id: true, transferNumber: true, fromWarehouseId: true, fromWarehouseCode: true, toWarehouseId: true, toWarehouseCode: true, status: true,
    dispatchMovementId: true, documentRef: true, dispatchedAt: true, completedAt: true, lineCount: true, createdByUserId: true, createdAt: true, version: true,
} satisfies Prisma.ErpStockTransferSelect;
export type TransferRow = Prisma.ErpStockTransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

const LINE_SELECT = {
    id: true, transferId: true, lineNo: true, itemId: true, itemSku: true, lotId: true, lotCode: true, expiryDay: true, serialId: true, serialCode: true,
    unitCode: true, sent: true, received: true,
} satisfies Prisma.ErpStockTransferLineSelect;
export type TransferLineRow = Prisma.ErpStockTransferLineGetPayload<{ select: typeof LINE_SELECT }>;

export const EXCEPTION_SELECT = {
    id: true, exceptionNumber: true, kind: true, transferId: true, transferLineId: true, warehouseId: true, warehouseCode: true, itemId: true, itemSku: true,
    lotCode: true, serialCode: true, unitCode: true, quantity: true, state: true, outcome: true, reportedByUserId: true, reportedAt: true,
    resolvedByUserId: true, resolvedAt: true, movementId: true, correctionId: true, taskId: true, version: true,
    transfer: { select: { transferNumber: true, fromWarehouseId: true, fromWarehouseCode: true } },
} satisfies Prisma.ErpStockExceptionSelect;
export type ExceptionRow = Prisma.ErpStockExceptionGetPayload<{ select: typeof EXCEPTION_SELECT }>;

export function exceptionView(ctx: RequestContext, { transfer, quantity, ...row }: ExceptionRow) {
    const open = row.state === 'OPEN' && isErpPerson(ctx);
    return {
        ...row, ...transfer,
        quantity: formatQuantity(quantityOf(quantity)), reportedAt: row.reportedAt.toISOString(), resolvedAt: row.resolvedAt?.toISOString() ?? null,
        /** What the caller could do now, as the usecase decides it. */
        can: {
            resolve: open && holdsErpInventoryKey(ctx, 'warehouse'),
            writeOff: open && holdsErpInventoryKey(ctx, 'approve') && row.reportedByUserId !== ctx.userId,
        },
    };
}
export type StockExceptionView = ReturnType<typeof exceptionView>;

export async function readExceptionInTx(db: PrismaTx, ctx: RequestContext, exceptionId: string): Promise<ExceptionRow> {
    const row = isErpRecordId(exceptionId)
        ? await db.erpStockException.findFirst({ where: { tenantId: ctx.tenantId, id: exceptionId }, select: EXCEPTION_SELECT })
        : null;
    if (!row) throw notFound('Stock exception not found.');
    return row;
}

export interface TransferRecord { transfer: TransferRow; lines: TransferLineRow[]; exceptions: ExceptionRow[] }

/** A transfer with its lines and exceptions, as they are now. */
export async function readTransferInTx(db: PrismaTx, ctx: RequestContext, transferId: string): Promise<TransferRecord> {
    const transfer = isErpRecordId(transferId)
        ? await db.erpStockTransfer.findFirst({ where: { tenantId: ctx.tenantId, id: transferId }, select: TRANSFER_SELECT })
        : null;
    if (!transfer) throw notFound('Transfer not found.');
    const where = { tenantId: ctx.tenantId, transferId: transfer.id };
    const lines = await db.erpStockTransferLine.findMany({ where, select: LINE_SELECT, orderBy: { lineNo: 'asc' }, take: ERP_STOCK_LINES_MAX });
    const exceptions = await db.erpStockException.findMany({ where, select: EXCEPTION_SELECT, orderBy: { exceptionNumber: 'asc' }, take: EXCEPTIONS_MAX });
    return { transfer, lines, exceptions };
}

/** One change of a transfer at a time. Taken after the items and the warehouses. */
export async function lockTransferInTx(db: PrismaTx, ctx: RequestContext, transferId: string): Promise<void> {
    await db.$queryRawUnsafe<{ id: string }[]>(
        'SELECT "id" FROM "ErpStockTransfer" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, transferId,
    );
}

/** Where every unit of a line is, in base units. */
export function breakdownOf(line: TransferLineRow, exceptions: readonly ExceptionRow[]) {
    return transferLineBreakdown(
        { sent: quantityOf(line.sent), received: quantityOf(line.received) },
        exceptions.flatMap((e) => (e.transferLineId === line.id ? [{ quantity: quantityOf(e.quantity), state: e.state, outcome: e.outcome }] : [])),
    );
}

export function transferRowView(row: TransferRow) {
    return {
        ...row, dispatchedAt: row.dispatchedAt.toISOString(), completedAt: row.completedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(),
    };
}

/** A transfer as an answer: its lines with where each unit is, its exceptions, and its movements in both warehouses. */
export async function transferViewInTx(db: PrismaTx, ctx: RequestContext, transferId: string) {
    const { transfer, lines, exceptions } = await readTransferInTx(db, ctx, transferId);
    const movements = await db.erpStockMovement.findMany({
        where: { tenantId: ctx.tenantId, sourceKind: 'TRANSFER', sourceId: transfer.id },
        select: { id: true, movementNumber: true, kind: true, warehouseId: true, warehouseCode: true, occurredAt: true, createdByUserId: true },
        orderBy: { movementNumber: 'asc' },
        take: MOVEMENTS_MAX,
    });
    const placed = lines.map((line) => ({ line, where: breakdownOf(line, exceptions) }));
    const act = holdsErpInventoryKey(ctx, 'warehouse') && placed.some((p) => p.where.receivable > BigInt(0));
    return {
        ...transferRowView(transfer),
        lines: placed.map(({ line, where }) => ({
            id: line.id, lineNo: line.lineNo, itemId: line.itemId, itemSku: line.itemSku, lotCode: line.lotCode,
            expiryDay: line.expiryDay ? dateAsDay(line.expiryDay) : null, serialCode: line.serialCode, unitCode: line.unitCode,
            sent: formatQuantity(quantityOf(line.sent)), arrived: formatQuantity(where.arrived), returned: formatQuantity(where.returned),
            writtenOff: formatQuantity(where.writtenOff), missing: formatQuantity(where.missing), inTransit: formatQuantity(where.inTransit),
            receivable: formatQuantity(where.receivable),
        })),
        exceptions: exceptions.map((e) => exceptionView(ctx, e)),
        movements: movements.map((m) => ({ ...m, occurredAt: m.occurredAt.toISOString() })),
        can: { receive: act, reportMissing: act && isErpPerson(ctx) },
    };
}
export type StockTransferView = Awaited<ReturnType<typeof transferViewInTx>>;
