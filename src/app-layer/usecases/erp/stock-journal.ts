/**
 * The ERP stock journal's one writer (Inflect Business P25.2a).
 *
 * `postStockMovementInTx` is the ONLY function that writes a movement and its
 * lines (`tests/guards/erp-stock-single-writer.test.ts`). The line trigger
 * moves the balance, the reservation, the serial and the cost event in the
 * same transaction, so no caller keeps a figure of its own.
 *
 * WHAT ANOTHER STEP DOES TO MOVE STOCK. In its own `runStockTx`:
 *   1. `lockStockInTx` with every warehouse and item it will touch, FIRST;
 *   2. its own source row (an order, a transfer) `FOR UPDATE`, by id;
 *   3. `findStockReplay`, then its own checks and its lines
 *      (`stock-lines.ts` builds them);
 *   4. `postStockMovementInTx`, naming its source.
 * The locks are always taken in that order (items, warehouses, source,
 * movement number), so two callers never wait on each other in a circle.
 *
 * A command answers once: the same command id and content returns the
 * movement already written, brake or no brake; another content is refused.
 *
 * @module usecases/erp/stock-journal
 */
import { randomUUID } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import {
    balanceKeyOf,
    ERP_STOCK_KIND_SOURCES,
    outgoingFirst,
    stockLineSignsFit,
    stockLockKeys,
    type StockMovementKind,
    type StockSourceKind,
} from '@/lib/erp/stock';
import { ERP_STOCK_WRITES_ACTIVE } from '@/lib/erp/stock-brake';
import { journalTriggerReason } from './journals';
import { assertErpCommandId } from './policy';
import { assertErpEffectsOpenInTx } from './cutover/authority';

/** The most lines one movement carries. */
export const ERP_STOCK_LINES_MAX = 1000;

/** How long a stock transaction may run: a large opening writes a thousand lines. */
export const ERP_STOCK_TX_TIMEOUT_MS = 60_000;

export interface StockLineInput {
    itemId: string;
    binId: string;
    lotId: string | null;
    serialId: string | null;
    /** Millionths of the base unit, signed as the kind asks. */
    onHandDelta: bigint;
    reservedDelta: bigint;
    /** What was entered, in `unitCode`: a positive canonical decimal. */
    quantityText: string;
    unitCode: string;
    /** The reservation a RELEASE or a DISPATCH uses. A RESERVATION makes its own. */
    reservationId?: string | null;
    /** The source's line this line is about, a plain id. */
    sourceLineId?: string | null;
    reversesLineId?: string | null;
}

export interface StockMovementInput {
    /** Only where the id is already named by an approved activation or correction. */
    id?: string;
    kind: StockMovementKind;
    warehouseId: string;
    occurredAt: Date;
    sourceKind: StockSourceKind;
    /** The order, transfer, activation or correction; null for DIRECT. */
    sourceId: string | null;
    orderReference?: string | null;
    documentRef?: string | null;
    reversesMovementId?: string | null;
    /** Who asked, where that is not the caller (an approval posts the preparer's request). */
    createdByUserId?: string;
    approvedByUserId?: string | null;
    commandId: string;
    commandHash: string;
    lines: readonly StockLineInput[];
}

const MOVEMENT_SELECT = {
    id: true, movementNumber: true, kind: true, warehouseId: true, warehouseCode: true, occurredAt: true, sourceKind: true,
    sourceId: true, orderReference: true, documentRef: true, reversesMovementId: true, lineCount: true, commandHash: true,
    createdByUserId: true, approvedByUserId: true, recordedAt: true,
    lines: {
        select: {
            id: true, lineNo: true, itemId: true, itemSku: true, binId: true, binCode: true, lotId: true, lotCode: true,
            serialId: true, serialCode: true, onHandDelta: true, reservedDelta: true, quantityText: true, unitCode: true,
            reservationId: true, sourceLineId: true, reversesLineId: true,
        },
        orderBy: { lineNo: 'asc' as const },
        take: ERP_STOCK_LINES_MAX,
    },
} as const;

export type StockMovementRow = NonNullable<Awaited<ReturnType<typeof readStockMovementInTx>>>;

/** One movement with its lines, or null. */
export async function readStockMovementInTx(db: PrismaTx, ctx: RequestContext, where: { id: string } | { commandId: string }) {
    return db.erpStockMovement.findFirst({ where: { tenantId: ctx.tenantId, ...where }, select: MOVEMENT_SELECT });
}

/** A movement as the API returns it: ids, codes and canonical quantities. */
export function stockMovementView(row: StockMovementRow) {
    return {
        id: row.id,
        movementNumber: row.movementNumber,
        kind: row.kind,
        warehouseId: row.warehouseId,
        warehouseCode: row.warehouseCode,
        occurredAt: row.occurredAt.toISOString(),
        recordedAt: row.recordedAt.toISOString(),
        sourceKind: row.sourceKind,
        sourceId: row.sourceId,
        orderReference: row.orderReference,
        documentRef: row.documentRef,
        reversesMovementId: row.reversesMovementId,
        createdByUserId: row.createdByUserId,
        approvedByUserId: row.approvedByUserId,
        lines: row.lines.map((l) => ({
            id: l.id,
            lineNo: l.lineNo,
            itemId: l.itemId,
            itemSku: l.itemSku,
            binId: l.binId,
            binCode: l.binCode,
            lotCode: l.lotCode,
            serialCode: l.serialCode,
            onHandDelta: formatQuantity(quantityOf(l.onHandDelta)),
            reservedDelta: formatQuantity(quantityOf(l.reservedDelta)),
            quantity: l.quantityText,
            unitCode: l.unitCode,
            reservationId: l.reservationId,
            sourceLineId: l.sourceLineId,
            reversesLineId: l.reversesLineId,
        })),
    };
}
export type StockMovementView = ReturnType<typeof stockMovementView>;

/**
 * A command id a caller may name. The journal's own (an approval's movements)
 * begin with `#`, so no caller can take one before it is used.
 */
export function assertStockCommandId(commandId: unknown): string {
    const id = assertErpCommandId(commandId);
    if (id.startsWith('#')) {
        throw badRequest('A command id of 8 to 200 characters is required.', { reason: 'ERP_COMMAND_ID_REQUIRED' });
    }
    return id;
}

/** The brake, asked by everything that would move stock and is not a replay. */
export function assertStockWritesActive(): void {
    if (!ERP_STOCK_WRITES_ACTIVE) {
        throw new ConflictError('Stock movements are paused.', { reason: 'ERP_STOCK_WRITES_PAUSED' });
    }
}

/** The database's refusal of a stock write as the caller's error, else the error itself. */
export function rethrowStockGuard(err: unknown): never {
    const reason = journalTriggerReason(err);
    switch (reason) {
        case 'ERP_STOCK_INSUFFICIENT':
            throw new ConflictError('There is not that much free stock.', { reason });
        case 'ERP_WAREHOUSE_FROZEN':
            throw new ConflictError('The warehouse is frozen: only an approved correction moves its stock.', { reason });
        case 'ERP_WAREHOUSE_ARCHIVED':
            throw new ConflictError('The warehouse is archived.', { reason });
        case 'ERP_STOCK_WRITER_EXTERNAL':
            throw new ConflictError('Another system keeps the stock of this warehouse.', { reason });
        case 'ERP_STOCK_BEFORE_CUTOVER':
            throw new ConflictError('That is before ERP took this warehouse over.', { reason });
        case 'ERP_STOCK_SERIAL_ON_HAND':
            throw new ConflictError('That serial number is already on hand.', { reason });
        case 'ERP_STOCK_SERIAL_RECEIVED':
            throw new ConflictError('That serial number was already received.', { reason });
        case 'ERP_STOCK_QUARANTINED':
            throw new ConflictError('Quarantined stock is not available.', { reason });
        case 'ERP_STOCK_LOT_EXPIRED':
            throw new ConflictError('That lot has expired.', { reason });
        case 'ERP_STOCK_RESERVATION_SPENT':
            throw new ConflictError('Less than that is still reserved.', { reason });
        case 'ERP_STOCK_RESERVATION_INVALID':
            throw new ConflictError('That reservation cannot be used here.', { reason });
        case 'ERP_STOCK_NOT_REVERSIBLE':
            throw new ConflictError('That movement cannot be undone.', { reason });
        case 'ERP_STOCK_ALREADY_REVERSED':
            throw new ConflictError('That movement was already undone.', { reason });
        case 'ERP_BIN_INACTIVE':
            throw new ConflictError('That bin is retired.', { reason });
        case 'ERP_BIN_HOLDS_STOCK':
            throw new ConflictError('This bin still holds stock. Move it to another bin first.', { reason });
        case 'ERP_ITEM_TRACKING_FIXED':
            throw new ConflictError('This item has already moved in stock, so how it is tracked is kept.', { reason });
        case 'ERP_ITEM_NOT_GOODS':
            throw new ConflictError('Only goods are kept in stock.', { reason });
        case 'ERP_STOCK_HANDBACK_RESERVED':
            throw new ConflictError('Stock is still reserved here. Dispatch or release it first.', { reason });
        case 'ERP_STOCK_HANDBACK_IN_TRANSIT':
            throw new ConflictError('A transfer of this warehouse is still on its way.', { reason });
        case 'ERP_TRANSFER_BETWEEN_COMPANIES':
            throw new ConflictError('These warehouses are in the books of two companies. Goods between companies are sold, not transferred.', { reason });
        case 'ERP_STOCK_TRANSFER_EXCEEDED':
            throw new ConflictError('No more than what is still on its way can arrive or be missing.', { reason });
        case 'ERP_STOCK_TRANSFER_BEFORE_DISPATCH':
            throw new ConflictError('That is before the transfer was sent.', { reason });
        case 'ERP_STOCK_EXCEPTION_RESOLVED':
            throw new ConflictError('That exception was already resolved.', { reason });
        case 'ERP_WAREHOUSE_NOT_RECONCILED':
            throw new ConflictError('The balances of this warehouse are not the sum of its journal. Correct them first.', { reason });
        case 'ERP_STOCK_OUTSTANDING':
            throw new ConflictError('The other system still holds stock for orders. Take every one of those over first.', {
                reason: 'ERP_STOCK_OUTSTANDING_UNACKNOWLEDGED',
            });
        case 'ERP_SALES_ORDER_NOT_OPEN':
            throw new ConflictError('No stock moves for this sales order now.', { reason });
        case 'ERP_SALES_ORDER_OVER_RESERVED':
            throw new ConflictError('More would be reserved than the sales order still has to send.', { reason });
        case 'ERP_SALES_ORDER_OVER_DISPATCH':
            throw new ConflictError('More would go out than the sales order asks for.', { reason });
        case 'ERP_SALES_ORDER_OVER_RETURN':
            throw new ConflictError('More would come back than went out on a line of the sales order.', { reason });
        case 'ERP_SALES_ORDER_NOT_DELIVERED':
            throw new ConflictError('A customer returns only what was recorded as delivered.', { reason });
        case 'ERP_SALES_ORDER_OUTCOME_RECORDED':
            throw new ConflictError('What became of this dispatch is recorded, so it is not reversed.', { reason });
        case 'ERP_SALES_ORDER_RESERVED':
            throw new ConflictError('Stock is still reserved for this sales order. Release it first.', { reason });
        case 'ERP_DELIVERY_OUTCOME_REVERSED':
            throw new ConflictError('That dispatch was reversed.', { reason });
        case 'ERP_DELIVERY_OUTCOME_CAME_BACK':
            throw new ConflictError('Goods of this dispatch came back undelivered.', { reason });
        case 'ERP_DELIVERY_OUTCOME_DAY':
            throw badRequest('An outcome is dated from its dispatch to today.', { reason: 'ERP_FIELD_INVALID', field: 'outcomeDay' });
        case 'ERP_PURCHASE_ORDER_NOT_OPEN':
            throw new ConflictError('Nothing can be received on this purchase order now.', { reason });
        case 'ERP_PURCHASE_ORDER_OVER_RECEIPT':
            throw new ConflictError('More would be kept than was ordered.', { reason });
        case 'ERP_PURCHASE_ORDER_OVER_RETURN':
            throw new ConflictError('More would be sent back than was received and kept.', { reason });
        case 'ERP_PURCHASE_ORDER_RETURNED':
            throw new ConflictError('Part of that delivery was sent back to the supplier. Undo that first.', { reason });
        case 'ERP_PURCHASE_ORDER_SOURCE':
        case 'ERP_STOCK_TRACKING':
        case 'ERP_STOCK_TRANSFER_INVALID':
        case 'ERP_STOCK_EXCEPTION_INVALID':
        case 'ERP_WAREHOUSE_SECOND_PERSON':
        case 'ERP_WAREHOUSE_FREEZE_FIXED':
        case 'ERP_STOCK_AUTHORITY_FIXED':
        case 'ERP_STOCK_AUTHORITY_ACTIVATION':
        case 'ERP_STOCK_AUTHORITY_OVERLAP':
        case 'ERP_STOCK_QUANTITY':
        case 'ERP_STOCK_MOVEMENT_INVALID':
        case 'ERP_STOCK_NOT_APPROVED':
        case 'ERP_STOCK_INCOMPLETE':
        case 'ERP_STOCK_NUMBER':
        case 'ERP_STOCK_FIXED':
        case 'ERP_STOCK_DECISION_FIXED':
        case 'ERP_SALES_ORDER_SOURCE':
        case 'ERP_STOCK_DERIVED':
            throw new ConflictError('The stock journal refused this movement.', { reason });
        default:
            throw err;
    }
}

/** A tenant transaction for stock work, whose refusals, a commit's included, are the caller's errors. */
export async function runStockTx<T>(ctx: RequestContext, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    try {
        return await runInTenantContext(ctx, work, { timeout: ERP_STOCK_TX_TIMEOUT_MS });
    } catch (err) {
        rethrowStockGuard(err);
    }
}

/**
 * Take the locks a stock write works under: the items, in the order of their
 * keys' hash in one statement, then the warehouses by id. Call it before
 * reading a balance or locking a source row, with every item and warehouse
 * the transaction will touch. `exclusive` is for an act that changes who
 * writes a warehouse, or its status: it waits for the movements in flight.
 */
export async function lockStockInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { warehouseIds: readonly string[]; itemIds: readonly string[]; exclusive?: boolean },
): Promise<void> {
    const keys = stockLockKeys(ctx.tenantId, input.itemIds);
    await db.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtext(x) AS k FROM unnest($1::text[]) AS x ORDER BY 1) AS keys',
        keys,
    );
    const ids = [...new Set(input.warehouseIds)].sort();
    const rows = await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT "id" FROM "ErpWarehouse" WHERE "tenantId" = $1 AND "id" = ANY ($2::text[]) ORDER BY "id" ${input.exclusive ? 'FOR NO KEY UPDATE' : 'FOR SHARE'}`,
        ctx.tenantId,
        ids,
    );
    if (rows.length !== ids.length) throw notFound('Warehouse not found.');
}

/** The answer a command already has, or null. The same id with other content is refused. */
export async function findStockReplay(
    db: PrismaTx,
    ctx: RequestContext,
    commandId: string,
    commandHash: string,
): Promise<StockMovementRow | null> {
    const prior = await readStockMovementInTx(db, ctx, { commandId });
    if (prior && prior.commandHash !== commandHash) {
        throw new ConflictError('This command id was used for another stock movement.', { reason: 'ERP_STOCK_COMMAND_REUSED' });
    }
    return prior;
}

function invalidMovement(field: string): never {
    throw badRequest('That stock movement cannot be written.', { reason: 'ERP_STOCK_MOVEMENT_INVALID', field });
}

/** What a caller of the writer got wrong, before the database is asked. */
function assertMovementShape(input: StockMovementInput): void {
    if (!ERP_STOCK_KIND_SOURCES[input.kind].includes(input.sourceKind)) invalidMovement('sourceKind');
    if ((input.sourceKind === 'DIRECT') !== (input.sourceId === null)) invalidMovement('sourceId');
    if (input.lines.length < 1 || input.lines.length > ERP_STOCK_LINES_MAX) invalidMovement('lines');
    for (const line of input.lines) {
        if (!stockLineSignsFit(input.kind, line.onHandDelta, line.reservedDelta)) invalidMovement('quantity');
    }
}

/**
 * Write one movement and its lines. The one writer of both tables.
 *
 * `replayed` is true where this command already wrote its movement; nothing
 * was written then.
 */
export async function postStockMovementInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: StockMovementInput,
): Promise<{ movement: StockMovementRow; replayed: boolean }> {
    assertMovementShape(input);
    await lockStockInTx(db, ctx, { warehouseIds: [input.warehouseId], itemIds: input.lines.map((l) => l.itemId) });
    // The number is the last lock: under it, one movement is written at a
    // time, and a command that raced this one is already visible.
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-number:${ctx.tenantId}`);
    const prior = await findStockReplay(db, ctx, input.commandId, input.commandHash);
    if (prior) return { movement: prior, replayed: true };
    assertStockWritesActive();
    // Stock is kept before a cutover too; only a restored workspace waits.
    await assertErpEffectsOpenInTx(db, ctx, { bookId: null, domain: 'STOCK', act: 'ISSUE' });

    const last = await db.erpStockMovement.findFirst({
        where: { tenantId: ctx.tenantId }, orderBy: { movementNumber: 'desc' }, select: { movementNumber: true },
    });
    const id = input.id ?? randomUUID();
    const lines = outgoingFirst(input.lines);
    try {
        await db.erpStockMovement.create({
            data: {
                id, tenantId: ctx.tenantId, movementNumber: (last?.movementNumber ?? 0) + 1, kind: input.kind,
                warehouseId: input.warehouseId, warehouseCode: '', occurredAt: input.occurredAt, sourceKind: input.sourceKind,
                sourceId: input.sourceId, orderReference: input.orderReference ?? null, documentRef: input.documentRef ?? null,
                reversesMovementId: input.reversesMovementId ?? null, lineCount: lines.length, commandId: input.commandId,
                commandHash: input.commandHash, createdByUserId: input.createdByUserId ?? ctx.userId,
                approvedByUserId: input.approvedByUserId ?? null,
            },
            select: { id: true },
        });
        // The codes and the key are the trigger's: it copies them from the rows it checked.
        await db.erpStockMovementLine.createMany({
            data: lines.map((l, i) => ({
                tenantId: ctx.tenantId, movementId: id, lineNo: i + 1, kind: input.kind, warehouseId: input.warehouseId,
                itemId: l.itemId, itemSku: '', binId: l.binId, binCode: '', lotId: l.lotId, lotCode: l.lotId ? '' : null,
                serialId: l.serialId, serialCode: l.serialId ? '' : null,
                balanceKey: balanceKeyOf({ warehouseId: input.warehouseId, binId: l.binId, itemId: l.itemId, lotId: l.lotId, serialId: l.serialId }),
                onHandDelta: formatQuantity(l.onHandDelta), reservedDelta: formatQuantity(l.reservedDelta),
                quantityText: l.quantityText, unitCode: l.unitCode,
                reservationId: input.kind === 'RESERVATION' ? randomUUID() : (l.reservationId ?? null),
                sourceLineId: l.sourceLineId ?? null, reversesLineId: l.reversesLineId ?? null,
            })),
        });
    } catch (err) {
        rethrowStockGuard(err);
    }
    const movement = await readStockMovementInTx(db, ctx, { id });
    if (!movement) throw notFound('Stock movement not found.');
    await logEvent(db, ctx, {
        action: 'ERP_STOCK_MOVEMENT_POSTED',
        entityType: 'ErpStockMovement',
        entityId: id,
        detailsJson: {
            category: 'custom', event: 'erp_stock_movement_posted', movementNumber: movement.movementNumber, kind: movement.kind,
            warehouseId: movement.warehouseId, sourceKind: movement.sourceKind, lineCount: movement.lineCount,
            ...(movement.sourceId ? { sourceId: movement.sourceId } : {}),
            ...(movement.reversesMovementId ? { reversesMovementId: movement.reversesMovementId } : {}),
        },
    });
    return { movement, replayed: false };
}
