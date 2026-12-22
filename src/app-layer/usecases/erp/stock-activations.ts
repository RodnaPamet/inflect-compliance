/**
 * ERP taking over a warehouse's stock, and giving it back (Inflect Business
 * P25.2a, U15).
 *
 * One person prepares the counted opening stock at a cutover instant, with
 * what the other system still held for orders; another approves it. The
 * approval closes the other system's window at the cutover, opens ERP's, and
 * posts the opening and the held stock in ONE transaction, so no moment has
 * two writers and none has stock without its reservations. Outstanding
 * reservations are never carried silently: the approver names every line
 * that has one.
 *
 * Handing back closes ERP's window. ERP's balances stay as they were and are
 * no longer read as anybody's figures; a later activation writes them out
 * before it opens the new count, in the same transaction.
 *
 * @module usecases/erp/stock-activations
 */
import { randomUUID } from 'node:crypto';
import type { ErpStockDecisionStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { isLotExpired, stockDayOf } from '@/lib/erp/stock';
import {
    assertMayDecideStock,
    assertStockDecider,
    plannedLinesOf,
    plannedStockLinesInTx,
    stockDecisionCan,
    stockDecisionReplayed,
    type StockDecisionInput,
    type StockPlannedLine,
} from './stock-decisions';
import {
    assertStockCommandId,
    assertStockWritesActive,
    ERP_STOCK_LINES_MAX,
    lockStockInTx,
    postStockMovementInTx,
    runStockTx,
    type StockLineInput,
} from './stock-journal';
import { arrivingUnits, enteredQuantity, invalidStockField, readStockBinsInTx, readStockItemsInTx } from './stock-lines';
import { cleanStockReference } from './stock-movements';
import { assertErpInventory, assertErpInventoryPerson, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';

const ZERO = BigInt(0);

const ACTIVATION_SELECT = {
    id: true, warehouseId: true, cutoverAt: true, linesJson: true, contentHash: true, emptyOpening: true, externalOutstandingRef: true,
    outstandingAcknowledged: true, status: true, preparedByUserId: true, preparedAt: true, decidedByUserId: true, decidedAt: true,
    movementId: true, reservationMovementId: true, writeOutMovementId: true, commandHash: true, version: true,
} satisfies Prisma.ErpStockActivationSelect;
type ActivationRow = Prisma.ErpStockActivationGetPayload<{ select: typeof ACTIVATION_SELECT }>;

function activationView(ctx: RequestContext, row: ActivationRow) {
    const { linesJson, commandHash: _hash, ...rest } = row;
    const lines = plannedLinesOf(linesJson).map((l, i) => ({ lineNo: i + 1, ...l }));
    return { ...rest, lines, can: stockDecisionCan(ctx, row) };
}
export type StockActivationView = ReturnType<typeof activationView>;

async function readActivation(db: PrismaTx, ctx: RequestContext, id: string): Promise<ActivationRow> {
    const row = isErpRecordId(id)
        ? await db.erpStockActivation.findFirst({ where: { tenantId: ctx.tenantId, id }, select: ACTIVATION_SELECT })
        : null;
    if (!row) throw notFound('Activation not found.');
    return row;
}

const AUTHORITY_SELECT = { id: true, writer: true, externalSystem: true, validFrom: true, validTo: true } satisfies Prisma.ErpStockAuthoritySelect;

/** Who writes the warehouse's stock now. */
export async function readOpenStockWindowInTx(db: PrismaTx, ctx: RequestContext, warehouseId: string) {
    return db.erpStockAuthority.findFirst({ where: { tenantId: ctx.tenantId, warehouseId, validTo: null }, select: AUTHORITY_SELECT });
}

/** The warehouse is in use, and ERP does not write it yet. */
async function assertActivatable(db: PrismaTx, ctx: RequestContext, warehouseId: string, cutoverAt: Date) {
    const warehouse = isErpRecordId(warehouseId)
        ? await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: warehouseId }, select: { status: true } })
        : null;
    if (!warehouse) throw notFound('Warehouse not found.');
    if (warehouse.status === 'ARCHIVED') throw new ConflictError('The warehouse is archived.', { reason: 'ERP_WAREHOUSE_ARCHIVED' });
    if (warehouse.status === 'FROZEN') {
        throw new ConflictError('The warehouse is frozen: only an approved correction moves its stock.', { reason: 'ERP_WAREHOUSE_FROZEN' });
    }
    const open = await readOpenStockWindowInTx(db, ctx, warehouseId);
    if (open?.writer === 'ERP') throw new ConflictError('ERP already keeps the stock of this warehouse.', { reason: 'ERP_STOCK_ALREADY_ACTIVE' });
    if (open && open.validFrom.getTime() >= cutoverAt.getTime()) {
        throw new ConflictError('The cutover is after the other system began to keep this stock.', { reason: 'ERP_STOCK_CUTOVER_TOO_EARLY' });
    }
    return open;
}

export interface StockActivationLineRequest {
    itemId: string;
    binId: string;
    /** Counted, in `unitId` else the base unit. Left out for a serial number, which is one unit. */
    quantity?: string | null;
    unitId?: string | null;
    lotCode?: string | null;
    expiryDay?: string | null;
    serialCode?: string | null;
    /** How much of it the other system holds for orders, in the same unit. */
    externalReserved?: string | null;
}

export interface PrepareStockActivationInput {
    warehouseId: string;
    /** The instant ERP's figures begin. It must have passed before the approval. */
    cutoverAt: string;
    lines: readonly StockActivationLineRequest[];
    /** Said outright where the warehouse holds nothing. */
    emptyOpening?: boolean;
    /** The other system's list of what it still holds for orders. */
    externalOutstandingRef?: string | null;
    commandId: string;
}

/** The counted lines, checked against the items, the bins and the cutover's day. */
async function plannedOpening(db: PrismaTx, ctx: RequestContext, input: PrepareStockActivationInput, cutoverAt: Date): Promise<StockPlannedLine[]> {
    if (input.lines.length === 0) return [];
    const items = await readStockItemsInTx(db, ctx, input.lines.map((l) => l.itemId));
    const bins = await readStockBinsInTx(db, ctx, input.warehouseId, input.lines.map((l) => l.binId));
    if ([...bins.values()].some((b) => !b.active)) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
    const units = arrivingUnits(
        items, input.lines.map(({ serialCode, ...l }) => ({ ...l, serialCodes: serialCode ? [serialCode] : [], sourceLineId: null })),
    );
    const day = stockDayOf(cutoverAt);
    const seen = new Set<string>();
    // One line is one unit here: a line names at most one serial number.
    return units.map((u, i) => {
        const place = [u.itemId, u.binId, u.lotCode ?? '-', u.serialCode ?? '-'].join(':');
        if (seen.has(place)) invalidStockField('lines', 'An item is counted once per bin, lot and serial number.');
        seen.add(place);
        const item = items.get(u.itemId);
        const asked = input.lines[i];
        const held = asked.externalReserved == null || !item ? ZERO : enteredQuantity(item, asked.externalReserved, asked.unitId).base;
        if (held > u.quantity.base) invalidStockField('externalReserved', 'No more is held for orders than was counted.');
        if (held > ZERO && (bins.get(u.binId)?.binUse !== 'STORAGE' || isLotExpired(u.expiryDay, day))) {
            invalidStockField('externalReserved', 'Quarantined and expired stock is not held for an order.');
        }
        return {
            itemId: u.itemId, binId: u.binId, lotCode: u.lotCode, expiryDay: u.expiryDay, serialCode: u.serialCode,
            quantity: formatQuantity(u.quantity.base), externalReserved: formatQuantity(held),
        };
    });
}

const heldLines = (lines: readonly StockPlannedLine[]): number[] =>
    lines.flatMap((l, i) => (quantityOf(l.externalReserved ?? '0') > ZERO ? [i + 1] : []));

/** Prepare ERP's takeover of a warehouse. Nothing moves until another person approves it. */
export async function prepareStockActivation(ctx: RequestContext, input: PrepareStockActivationInput): Promise<{ activation: StockActivationView; replayed: boolean }> {
    await assertErpInventoryPerson(ctx, 'manage', 'ErpStockActivation', input.warehouseId);
    const commandId = assertStockCommandId(input.commandId);
    const cutoverAt = new Date(input.cutoverAt);
    if (Number.isNaN(cutoverAt.getTime())) invalidStockField('cutoverAt', 'A time is an ISO 8601 instant.');
    if (input.lines.length > ERP_STOCK_LINES_MAX) invalidStockField('lines', 'At most 1000 lines are counted at once.');
    const emptyOpening = input.emptyOpening ?? false;
    if (emptyOpening !== (input.lines.length === 0)) {
        invalidStockField('emptyOpening', 'An opening counts its stock, or says outright that there is none.');
    }
    const externalOutstandingRef = cleanStockReference('externalOutstandingRef', input.externalOutstandingRef);
    const commandHash = erpFingerprint({
        warehouseId: input.warehouseId, cutoverAt: cutoverAt.toISOString(), emptyOpening, externalOutstandingRef,
        lines: input.lines.map((l) => ({
            itemId: l.itemId, binId: l.binId, quantity: l.quantity ?? null, unitId: l.unitId ?? null, lotCode: l.lotCode ?? null,
            expiryDay: l.expiryDay ?? null, serialCode: l.serialCode ?? null, externalReserved: l.externalReserved ?? null,
        })),
    });
    return runStockTx(ctx, async (db) => {
        await lockStockInTx(db, ctx, { warehouseIds: [input.warehouseId], itemIds: [], exclusive: true });
        const prior = await db.erpStockActivation.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: ACTIVATION_SELECT });
        if (prior) {
            if (prior.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another activation.', { reason: 'ERP_STOCK_COMMAND_REUSED' });
            }
            return { activation: activationView(ctx, prior), replayed: true };
        }
        await assertActivatable(db, ctx, input.warehouseId, cutoverAt);
        const waiting = await db.erpStockActivation.findFirst({
            where: { tenantId: ctx.tenantId, warehouseId: input.warehouseId, status: 'PREPARED' }, select: { id: true },
        });
        if (waiting) {
            throw new ConflictError('An activation of this warehouse waits for its decision.', { reason: 'ERP_STOCK_ACTIVATION_WAITING', activationId: waiting.id });
        }
        const lines = await plannedOpening(db, ctx, input, cutoverAt);
        if (heldLines(lines).length > 0 && externalOutstandingRef === null) {
            invalidStockField('externalOutstandingRef', 'Name the other system\'s list of what it still holds for orders.');
        }
        const row = await db.erpStockActivation.create({
            data: {
                tenantId: ctx.tenantId, warehouseId: input.warehouseId, cutoverAt, linesJson: lines, emptyOpening, externalOutstandingRef,
                contentHash: erpFingerprint({ warehouseId: input.warehouseId, cutoverAt: cutoverAt.toISOString(), emptyOpening, externalOutstandingRef, lines }),
                preparedByUserId: ctx.userId, commandId, commandHash,
            },
            select: ACTIVATION_SELECT,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_ACTIVATION_PREPARED', entityType: 'ErpStockActivation', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_stock_activation_prepared', warehouseId: row.warehouseId, cutoverAt: row.cutoverAt.toISOString(),
                lineCount: lines.length, heldLineCount: heldLines(lines).length, contentHash: row.contentHash,
            },
        });
        return { activation: activationView(ctx, row), replayed: false };
    });
}

/** What ERP still holds here from an earlier window. */
async function leftoverStock(db: PrismaTx, ctx: RequestContext, warehouseId: string) {
    const rows = await db.erpStockBalance.findMany({
        where: { tenantId: ctx.tenantId, warehouseId, onHand: { gt: 0 } },
        select: { itemId: true, binId: true, lotId: true, serialId: true, onHand: true, item: { select: { unit: { select: { unitCode: true } } } } },
        orderBy: { balanceKey: 'asc' },
        take: ERP_STOCK_LINES_MAX + 1,
    });
    if (rows.length > ERP_STOCK_LINES_MAX) {
        throw new ConflictError('Too much is left from the last time ERP kept this warehouse. Correct it out first.', { reason: 'ERP_STOCK_TOO_MANY_PLACES' });
    }
    return rows;
}

export interface DecideStockActivationInput extends StockDecisionInput {
    /** Every line number whose outstanding external reservation becomes ERP's. */
    acknowledgedLines?: readonly number[];
}

/** Approve, which takes the warehouse over at the cutover, or reject. */
export async function decideStockActivation(
    ctx: RequestContext,
    activationId: string,
    input: DecideStockActivationInput,
): Promise<{ activation: StockActivationView; replayed: boolean }> {
    await assertMayDecideStock(ctx, 'ErpStockActivation', activationId);
    return runStockTx(ctx, async (db) => {
        const named = await readActivation(db, ctx, activationId);
        await assertStockDecider(ctx, 'ErpStockActivation', named, input.decision);
        const lines = plannedLinesOf(named.linesJson);
        const { warehouseId, cutoverAt } = named;
        const itemIds = [...lines.map((l) => l.itemId), ...(await leftoverStock(db, ctx, warehouseId)).map((b) => b.itemId)];
        await lockStockInTx(db, ctx, { warehouseIds: [warehouseId], itemIds, exclusive: true });
        const row = await readActivation(db, ctx, activationId);
        if (stockDecisionReplayed(ctx, row, input)) return { activation: activationView(ctx, row), replayed: true };

        if (input.decision === 'REJECT') {
            await db.erpStockActivation.updateMany({
                where: { tenantId: ctx.tenantId, id: row.id, version: row.version },
                data: { status: 'REJECTED', decidedByUserId: ctx.userId, decidedAt: new Date(), version: { increment: 1 } },
            });
            await logDecision(db, ctx, row, false, {});
            return { activation: activationView(ctx, await readActivation(db, ctx, row.id)), replayed: false };
        }

        assertStockWritesActive();
        const open = await assertActivatable(db, ctx, warehouseId, cutoverAt);
        if (cutoverAt.getTime() > Date.now()) {
            throw new ConflictError('The cutover has not been reached.', { reason: 'ERP_STOCK_CUTOVER_NOT_REACHED' });
        }
        const held = heldLines(lines);
        const acknowledged = new Set(input.acknowledgedLines ?? []);
        const missing = held.filter((lineNo) => !acknowledged.has(lineNo));
        if (missing.length > 0) {
            throw new ConflictError('The other system still holds stock for orders. Take every one of those over first.', {
                reason: 'ERP_STOCK_OUTSTANDING_UNACKNOWLEDGED', lines: missing,
            });
        }
        const leftovers = await leftoverStock(db, ctx, warehouseId);
        const movementId = lines.length > 0 ? randomUUID() : null;
        const reservationMovementId = held.length > 0 ? randomUUID() : null;
        const writeOutMovementId = leftovers.length > 0 ? randomUUID() : null;
        await db.erpStockActivation.updateMany({
            where: { tenantId: ctx.tenantId, id: row.id, version: row.version },
            data: {
                status: 'APPROVED', decidedByUserId: ctx.userId, decidedAt: new Date(), outstandingAcknowledged: held.length > 0,
                movementId, reservationMovementId, writeOutMovementId, version: { increment: 1 },
            },
        });
        if (open) {
            await db.erpStockAuthority.updateMany({ where: { tenantId: ctx.tenantId, id: open.id, validTo: null }, data: { validTo: cutoverAt } });
        }
        await db.erpStockAuthority.create({
            data: { tenantId: ctx.tenantId, warehouseId, writer: 'ERP', validFrom: cutoverAt, activationId: row.id, createdByUserId: ctx.userId },
            select: { id: true },
        });

        const post = (id: string, kind: 'CORRECTION' | 'OPENING' | 'RESERVATION', part: string, posted: StockLineInput[]) =>
            postStockMovementInTx(db, ctx, {
                id, kind, warehouseId, occurredAt: cutoverAt, sourceKind: 'ACTIVATION', sourceId: row.id,
                orderReference: kind === 'RESERVATION' ? row.externalOutstandingRef : null,
                createdByUserId: row.preparedByUserId, approvedByUserId: ctx.userId,
                commandId: `#activation:${row.id}:${part}`, commandHash: row.contentHash, lines: posted,
            });
        if (writeOutMovementId) {
            await post(writeOutMovementId, 'CORRECTION', 'writeout', leftovers.map((b) => ({
                itemId: b.itemId, binId: b.binId, lotId: b.lotId, serialId: b.serialId, onHandDelta: -quantityOf(b.onHand),
                reservedDelta: ZERO, quantityText: formatQuantity(quantityOf(b.onHand)), unitCode: b.item.unit.unitCode,
            })));
        }
        if (movementId) {
            const opening = await plannedStockLinesInTx(db, ctx, lines);
            await post(movementId, 'OPENING', 'opening', opening);
            if (reservationMovementId) {
                await post(reservationMovementId, 'RESERVATION', 'reservation', held.map((lineNo) => {
                    const reservedDelta = quantityOf(lines[lineNo - 1].externalReserved ?? '0');
                    return { ...opening[lineNo - 1], onHandDelta: ZERO, reservedDelta, quantityText: formatQuantity(reservedDelta) };
                }));
            }
        }
        await logDecision(db, ctx, row, true, { movementId, reservationMovementId, writeOutMovementId, heldLineCount: held.length });
        return { activation: activationView(ctx, await readActivation(db, ctx, row.id)), replayed: false };
    });
}

async function logDecision(
    db: PrismaTx, ctx: RequestContext, row: ActivationRow,
    approved: boolean, more: Record<string, string | number | null>,
): Promise<void> {
    await logEvent(db, ctx, {
        action: approved ? 'ERP_STOCK_ACTIVATION_APPROVED' : 'ERP_STOCK_ACTIVATION_REJECTED', entityType: 'ErpStockActivation', entityId: row.id,
        detailsJson: {
            category: 'custom', event: approved ? 'erp_stock_activation_approved' : 'erp_stock_activation_rejected',
            warehouseId: row.warehouseId, cutoverAt: row.cutoverAt.toISOString(),
            preparedByUserId: row.preparedByUserId, contentHash: row.contentHash, ...more,
        },
    });
}

export interface HandBackErpStockInput {
    /** The ERP window that is closed: the one the caller read. */
    authorityId: string;
    /** The system that keeps the stock from now on, for people to read. */
    externalSystem?: string | null;
}

/**
 * Give a warehouse's stock back to another system, from now. Refused while
 * stock is reserved or on its way, so nothing promised is left with nobody
 * to keep it. Allowed while stock writes are paused: it writes no movement.
 */
export async function handBackErpStock(ctx: RequestContext, warehouseId: string, input: HandBackErpStockInput) {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpWarehouse', warehouseId);
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    const externalSystem = input.externalSystem ? sanitizePlainText(input.externalSystem).replace(/\s+/g, ' ').trim() : '';
    if (externalSystem.length > 80) invalidStockField('externalSystem', 'A system\'s name is at most 80 characters.');
    return runStockTx(ctx, async (db) => {
        await lockStockInTx(db, ctx, { warehouseIds: [warehouseId], itemIds: [], exclusive: true });
        const open = await readOpenStockWindowInTx(db, ctx, warehouseId);
        if (!open || open.id !== input.authorityId || open.writer !== 'ERP') throw erpStaleVersion('stock window', open);
        const reserved = await db.erpStockBalance.findFirst({ where: { tenantId: ctx.tenantId, warehouseId, reserved: { gt: 0 } }, select: { id: true } });
        if (reserved) throw new ConflictError('Stock is still reserved here. Dispatch or release it first.', { reason: 'ERP_STOCK_HANDBACK_RESERVED' });
        // Sent from here or on its way here: whoever takes the warehouse over could not account for it.
        const moving = await db.erpStockTransfer.findFirst({
            where: { tenantId: ctx.tenantId, status: { not: 'COMPLETED' }, OR: [{ fromWarehouseId: warehouseId }, { toWarehouseId: warehouseId }] },
            select: { id: true },
        });
        if (moving) {
            throw new ConflictError('A transfer of this warehouse is still on its way.', { reason: 'ERP_STOCK_HANDBACK_IN_TRANSIT', transferId: moving.id });
        }
        // A window is longer than nothing, whatever the clocks say.
        const at = new Date(Math.max(Date.now(), open.validFrom.getTime() + 1));
        await db.erpStockAuthority.updateMany({ where: { tenantId: ctx.tenantId, id: open.id, validTo: null }, data: { validTo: at } });
        const authority = await db.erpStockAuthority.create({
            data: { tenantId: ctx.tenantId, warehouseId, writer: 'EXTERNAL', externalSystem: externalSystem || null, validFrom: at, createdByUserId: ctx.userId },
            select: AUTHORITY_SELECT,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STOCK_HANDED_BACK', entityType: 'ErpWarehouse', entityId: warehouseId,
            detailsJson: { category: 'custom', event: 'erp_stock_handed_back', closedAuthorityId: open.id, authorityId: authority.id, at: at.toISOString() },
        });
        return { warehouseId, authority };
    });
}

export interface StockDecisionListQuery { warehouseId?: string; status?: ErpStockDecisionStatus; cursor?: string; pageSize?: number }

/** Activations, newest first, without their lines. */
export async function listStockActivations(ctx: RequestContext, query: StockDecisionListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpStockActivation');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpStockActivation.findMany({
            where: { tenantId: ctx.tenantId, ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}), ...(query.status ? { status: query.status } : {}) },
            orderBy: [{ preparedAt: 'desc' }, { id: 'desc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: {
                id: true, warehouseId: true, cutoverAt: true, emptyOpening: true, status: true, preparedByUserId: true, preparedAt: true,
                decidedByUserId: true, decidedAt: true,
            },
        });
        const items = rows.slice(0, take).map((r) => ({ ...r, can: stockDecisionCan(ctx, r) }));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

export async function getStockActivation(ctx: RequestContext, activationId: string): Promise<StockActivationView> {
    await assertErpInventory(ctx, 'view', 'ErpStockActivation', activationId);
    return runInTenantContext(ctx, async (db) => activationView(ctx, await readActivation(db, ctx, activationId)));
}
