/**
 * Units that were sent and did not arrive (Inflect Business P25.2b).
 *
 * Reporting moves nothing: the units stay in transit, no receipt may take
 * them, and somebody gets one task about them. They leave transit when the
 * exception is resolved, once:
 *
 * - FOUND puts them on hand at the destination.
 * - RETURNED_TO_SOURCE puts them back on hand where they came from.
 * - WRITTEN_OFF puts them on hand at the destination and takes them off again
 *   with an approved correction, so the journal keeps every unit that was
 *   sent and says where the missing ones went. It takes a second person, who
 *   may approve and did not report them.
 *
 * Reporting stays open while stock writes are paused: it writes no movement,
 * and a missing unit nobody may record is a unit nobody looks for.
 *
 * @module usecases/erp/stock-exceptions
 */
import { randomUUID } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import {
    changeModuleTaskInTx,
    createModuleTaskInTx,
    moduleTaskFingerprint,
    moduleTasksChanged,
    readModuleTaskInTx,
} from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { permissionsForMembership } from '@/lib/permissions';
import { dateAsDay, ERP_DEFAULT_TIME_ZONE } from '@/lib/erp/books';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { stockDayOf } from '@/lib/erp/stock';
import { stockExceptionLabel, stockTransferLabel, type StockExceptionResolution, type StockExceptionState } from '@/lib/erp/stock-transfers';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import {
    assertStockCommandId,
    assertStockWritesActive,
    findStockReplay,
    lockStockInTx,
    postStockMovementInTx,
    runStockTx,
    stockMovementView,
    type StockMovementView,
} from './stock-journal';
import { prepareTransferWriteOffInTx } from './stock-corrections';
import { enteredQuantity, readStockBinsInTx, readStockItemsInTx } from './stock-lines';
import {
    breakdownOf,
    EXCEPTION_SELECT,
    exceptionView,
    lockTransferInTx,
    readExceptionInTx,
    readTransferInTx,
    transferViewInTx,
    type StockExceptionView,
    type StockTransferView,
} from './stock-transfer-records';
import { assertErpInventory, assertErpInventoryPerson, erpFingerprint, erpPageSize, isErpRecordId, recordErpDenial } from './policy';

/** How long somebody has to find them before the task is due. */
const FIND_WITHIN_DAYS = 3;
const DAY_MS = 86_400_000;

/** Whether somebody can work on stock here: an active member with the key, read now. */
async function mayWorkWarehouse(db: PrismaTx, ctx: RequestContext, userId: string): Promise<boolean> {
    if (!isErpRecordId(userId)) return false;
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE' },
        select: { role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
    });
    return !!member && permissionsForMembership(member).erp_inventory.warehouse;
}

export interface ReportMissingStockInput {
    transferId: string;
    transferLineId: string;
    /** In `unitId`, else in the base unit; everything still on its way when left out. */
    quantity?: string | null;
    unitId?: string | null;
    /** Who looks for them; the reporter when left out. */
    assigneeUserId?: string | null;
    commandId: string;
}

/** Say that units of a transfer did not arrive. They stay in transit until somebody resolves it. */
export async function reportMissingStock(ctx: RequestContext, input: ReportMissingStockInput): Promise<{ exception: StockExceptionView; replayed: boolean }> {
    await assertErpInventoryPerson(ctx, 'warehouse', 'ErpStockTransfer', input.transferId);
    const commandId = assertStockCommandId(input.commandId);
    const { transferId, transferLineId } = input;
    const assigneeUserId = input.assigneeUserId ?? ctx.userId;
    const commandHash = erpFingerprint({
        act: 'MISSING', transferId, transferLineId, quantity: input.quantity ?? null, unitId: input.unitId ?? null, assigneeUserId: input.assigneeUserId ?? null,
    });
    const answer = await runStockTx(ctx, async (db) => {
        if (isErpRecordId(transferId)) await lockTransferInTx(db, ctx, transferId);
        const { transfer, lines, exceptions } = await readTransferInTx(db, ctx, transferId);
        // One at a time, so a command is answered once and the numbers have no gap.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-exception:${ctx.tenantId}`);
        const prior = await db.erpStockException.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another stock exception.', { reason: 'ERP_STOCK_COMMAND_REUSED' });
            }
            return { exception: exceptionView(ctx, await readExceptionInTx(db, ctx, prior.id)), replayed: true };
        }
        const line = lines.find((l) => l.id === transferLineId);
        if (!line) throw notFound('Transfer line not found.');
        const item = (await readStockItemsInTx(db, ctx, [line.itemId])).get(line.itemId);
        if (!item) throw notFound('Item not found.');
        const left = breakdownOf(line, exceptions).receivable;
        const quantity = input.quantity == null && input.unitId == null ? left : enteredQuantity(item, input.quantity, input.unitId).base;
        if (quantity > left || quantity <= BigInt(0)) {
            throw new ConflictError('No more than what is still on its way can arrive or be missing.', {
                reason: 'ERP_STOCK_TRANSFER_EXCEEDED', transferLineId: line.id, itemSku: line.itemSku, receivable: formatQuantity(left),
            });
        }
        const ineligible = badRequest('Choose somebody who works on stock here.', { reason: 'ERP_STOCK_ASSIGNEE_INELIGIBLE', field: 'assigneeUserId' });
        if (!(await mayWorkWarehouse(db, ctx, assigneeUserId))) throw ineligible;
        await assertSeatsInTx(db, ctx, 'ERP', [assigneeUserId], ineligible);
        const last = await db.erpStockException.findFirst({
            where: { tenantId: ctx.tenantId }, orderBy: { exceptionNumber: 'desc' }, select: { exceptionNumber: true },
        });
        const id = randomUUID();
        const exceptionNumber = (last?.exceptionNumber ?? 0) + 1;
        const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'workspaceText.erpStockException');
        const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
            title: t('title', { exception: stockExceptionLabel(exceptionNumber), transfer: stockTransferLabel(transfer.transferNumber) }),
            assigneeUserId,
            deadline: { kind: 'DATE', on: stockDayOf(new Date(Date.now() + FIND_WITHIN_DAYS * DAY_MS)), timeZone: ERP_DEFAULT_TIME_ZONE },
            links: [{ entityType: 'STOCK_EXCEPTION', entityId: id }],
            createKey: `erp:stock-exception:${id}`,
            createFingerprint: moduleTaskFingerprint([id, transferLineId, assigneeUserId, formatQuantity(quantity)]),
            auditEvent: 'erp_stock_exception_reported',
        });
        // The place and the item are the trigger's to set.
        await db.erpStockException.create({
            data: {
                id, tenantId: ctx.tenantId, exceptionNumber, kind: 'TRANSFER_MISSING', transferId: transfer.id, transferLineId: line.id, warehouseId: '',
                warehouseCode: '', itemId: '', itemSku: '', unitCode: '', quantity: formatQuantity(quantity), reportedByUserId: ctx.userId, taskId: task.id,
                commandId, commandHash,
            },
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_EXCEPTION_REPORTED', entityType: 'ErpStockException', entityId: id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_exception_reported', exceptionNumber, transferId: transfer.id, transferNumber: transfer.transferNumber,
                transferLineId: line.id, itemSku: line.itemSku, quantity: formatQuantity(quantity), taskId: task.id, assigneeUserId,
            },
        });
        return { exception: exceptionView(ctx, await readExceptionInTx(db, ctx, id)), replayed: false };
    });
    if (!answer.replayed) await moduleTasksChanged(ctx);
    return answer;
}

/** The task is done when the units are accounted for, whoever holds it. */
async function closeExceptionTask(db: PrismaTx, ctx: RequestContext, taskId: string): Promise<void> {
    const change = { status: 'CLOSED' as const, completedAt: new Date() };
    const task = await readModuleTaskInTx(db, ctx, 'ERP', taskId);
    if (task.status === 'CLOSED' || task.status === 'CANCELED') return;
    if (await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, change)) return;
    const again = await readModuleTaskInTx(db, ctx, 'ERP', task.id);
    if (again.status === 'CLOSED' || again.status === 'CANCELED') return;
    await changeModuleTaskInTx(db, ctx, 'ERP', again.id, again.version, change);
}

export interface ResolveStockExceptionInput {
    outcome: StockExceptionResolution;
    /** Where the units are put down: a bin of the source for a return, of the destination otherwise. */
    binId: string;
    commandId: string;
}

export interface StockExceptionAnswer { exception: StockExceptionView; transfer: StockTransferView; movement: StockMovementView; replayed: boolean }

/** Say where the missing units turned out to be, once. */
export async function resolveStockException(ctx: RequestContext, exceptionId: string, input: ResolveStockExceptionInput): Promise<StockExceptionAnswer> {
    const { outcome, binId } = input;
    const writeOff = outcome === 'WRITTEN_OFF';
    await assertErpInventoryPerson(ctx, writeOff ? 'approve' : 'warehouse', 'ErpStockException', exceptionId);
    const commandId = assertStockCommandId(input.commandId);
    const commandHash = erpFingerprint({ act: 'RESOLVE_EXCEPTION', exceptionId, outcome, binId });
    const answer = await runStockTx(ctx, async (db): Promise<StockExceptionAnswer> => {
        // What was reported never changes, so the locks are chosen from it.
        const named = await readExceptionInTx(db, ctx, exceptionId);
        if (writeOff && named.reportedByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpStockException', exceptionId, 'ERP_STOCK_SECOND_PERSON');
            throw forbidden('Missing stock is written off by somebody other than the person who reported it.', { reason: 'ERP_STOCK_SECOND_PERSON' });
        }
        const warehouseId = outcome === 'RETURNED_TO_SOURCE' ? named.transfer.fromWarehouseId : named.warehouseId;
        await lockStockInTx(db, ctx, { warehouseIds: [warehouseId], itemIds: [named.itemId] });
        await lockTransferInTx(db, ctx, named.transferId);
        const prior = await findStockReplay(db, ctx, commandId, commandHash);
        const answered = async (movement: StockMovementView, replayed: boolean): Promise<StockExceptionAnswer> => ({
            exception: exceptionView(ctx, await readExceptionInTx(db, ctx, exceptionId)),
            transfer: await transferViewInTx(db, ctx, named.transferId), movement, replayed,
        });
        if (prior) return answered(stockMovementView(prior), true);
        const { transfer, lines, exceptions } = await readTransferInTx(db, ctx, named.transferId);
        const row = exceptions.find((e) => e.id === named.id);
        const line = lines.find((l) => l.id === named.transferLineId);
        if (!row || !line) throw notFound('Stock exception not found.');
        if (row.state !== 'OPEN') throw new ConflictError('That exception was already resolved.', { reason: 'ERP_STOCK_EXCEPTION_RESOLVED' });
        assertStockWritesActive();
        const bin = (await readStockBinsInTx(db, ctx, warehouseId, [binId])).get(binId);
        if (!bin?.active) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
        const quantity = quantityOf(row.quantity);
        // Never before the dispatch, whatever two clocks say.
        const occurredAt = new Date(Math.max(Date.now(), transfer.dispatchedAt.getTime()));
        const correction = writeOff
            ? await prepareTransferWriteOffInTx(db, ctx, {
                  exceptionId, warehouseId, reportedByUserId: row.reportedByUserId, occurredAt, sourceLineId: line.id,
                  line: {
                      itemId: line.itemId, binId, lotCode: line.lotCode, expiryDay: line.expiryDay ? dateAsDay(line.expiryDay) : null,
                      serialCode: line.serialCode, quantity: formatQuantity(-quantity),
                  },
              })
            : null;
        const movementId = randomUUID();
        // First the exception, then its movement: the units it held back are
        // the ones the movement takes.
        await db.erpStockException.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, version: row.version },
            data: {
                state: 'RESOLVED', outcome, resolvedByUserId: ctx.userId, resolvedAt: new Date(), movementId, correctionId: correction?.correctionId ?? null,
                version: { increment: 1 },
            },
        });
        const { movement } = await postStockMovementInTx(db, ctx, {
            id: movementId, kind: 'TRANSFER_IN', warehouseId, occurredAt, sourceKind: 'TRANSFER', sourceId: transfer.id,
            orderReference: stockTransferLabel(transfer.transferNumber), documentRef: stockExceptionLabel(row.exceptionNumber), commandId, commandHash,
            lines: [{
                itemId: line.itemId, binId, lotId: line.lotId, serialId: line.serialId, onHandDelta: quantity, reservedDelta: BigInt(0),
                quantityText: formatQuantity(quantity), unitCode: line.unitCode, sourceLineId: line.id,
            }],
        });
        const writeOffMovementId = correction ? await correction.approve() : null;
        if (row.taskId) await closeExceptionTask(db, ctx, row.taskId);
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_EXCEPTION_RESOLVED', entityType: 'ErpStockException', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_exception_resolved', exceptionNumber: row.exceptionNumber, outcome, transferId: transfer.id,
                transferNumber: transfer.transferNumber, warehouseId, quantity: formatQuantity(quantity), reportedByUserId: row.reportedByUserId,
                movementId, movementNumber: movement.movementNumber, correctionId: correction?.correctionId ?? null, writeOffMovementId,
            },
        });
        return answered(stockMovementView(movement), false);
    });
    if (!answer.replayed) await moduleTasksChanged(ctx);
    return answer;
}

// ─── Reading ──────────────────────────────────────────────────────────────

export interface StockExceptionListQuery {
    /** Either end of the transfer. */
    warehouseId?: string;
    transferId?: string;
    itemId?: string;
    state?: StockExceptionState;
    cursor?: string;
    pageSize?: number;
}

/** Exceptions, newest first. */
export async function listStockExceptions(ctx: RequestContext, query: StockExceptionListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockException', query.warehouseId ?? '-');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpStockException.findMany({
            where: {
                tenantId: ctx.tenantId, ...(query.transferId ? { transferId: query.transferId } : {}),
                ...(query.itemId ? { itemId: query.itemId } : {}), ...(query.state ? { state: query.state } : {}),
                ...(query.warehouseId ? { OR: [{ warehouseId: query.warehouseId }, { transfer: { fromWarehouseId: query.warehouseId } }] } : {}),
            },
            orderBy: { exceptionNumber: 'desc' },
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: EXCEPTION_SELECT,
        });
        const items = rows.slice(0, take).map((r) => exceptionView(ctx, r));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

export async function getStockException(ctx: RequestContext, exceptionId: string): Promise<StockExceptionView> {
    await assertErpInventory(ctx, 'view', 'ErpStockException', exceptionId);
    return runInTenantContext(ctx, async (db) => exceptionView(ctx, await readExceptionInTx(db, ctx, exceptionId)));
}
