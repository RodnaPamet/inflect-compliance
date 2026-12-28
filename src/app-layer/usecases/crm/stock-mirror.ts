/**
 * Deliveries and returns mirrored from the stock provider onto sales orders
 * (Inflect Business P10.2). The provider is the authority on what physically
 * left and came back: CRM reads its movements a page at a time from the
 * connection's cursor, keeps each one under the provider's source id, and
 * counts it on the order its reference names. CRM writes nothing to the
 * stock system and posts no stock and no value: a movement here changes only
 * the order's fulfilment status and its history.
 *
 * A person who works deals asks for the read (`refreshCrmStockMovements`:
 * `crm.deals_manage`, never a key). It runs inline, at most
 * `CRM_STOCK_REFRESH_PAGES_MAX` pages; more waits for the next read
 * (`MORE_TO_READ`). The provider is asked outside any transaction, and each
 * movement is written in a transaction of its own that takes, in order, the
 * connection's refresh lock, the order's revision lock (the one a
 * cancellation and the finance offer take), the order's row and the order's
 * stock lock (the one the line trigger takes), so a delivery and a
 * cancellation never both win, and two reads of one page write each movement
 * once.
 *
 * A movement is kept once per connection and source id (unique). Read again
 * with the same content it is REPLAYED (nothing written); read again with
 * other content it is SOURCE_CHANGED: the first reading stands and an audit
 * row says so. Read through ANOTHER connection (the read adapter switched
 * with events pending), a movement its order already counted under the same
 * kind and source id is refused DUPLICATE_SOURCE_ID, and one under a
 * delivery reference already counted DUPLICATE_DELIVERY_REFERENCE, so the
 * same delivery never counts twice (P10.H). A movement that is not in the documented shape is kept
 * REFUSED as UNREADABLE when it has a usable source id; one without a usable
 * source id stops the read (`UNREADABLE_SOURCE`) and the cursor stays, so it
 * is never skipped. A readable movement is planned by the pure
 * `planStockMovement` and is APPLIED or REFUSED with a reason, never trimmed:
 * no over-delivery, no return of more than was delivered, no unit
 * conversion, no line it cannot place. The database holds the same limits
 * (trigger `crm_stock_movement_line_guard`).
 *
 * The cursor moves only after a whole page is written, by a conditional
 * update naming the cursor read (`CURSOR_MOVED` when another read moved it
 * first). An expired cursor is read again from the start, once; what was
 * kept replays. A read records its time and outcome on the connection, and
 * moves no version.
 *
 * `CRM_STOCK_REFRESH_ACTIVE` is the brake: off, a read is 409
 * `CRM_STOCK_REFRESH_PAUSED`, and what was mirrored stays.
 */
import type { CrmSalesOrderStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { forbidden, internal } from '@/lib/errors/types';
import type { RawStockMovement, StockFailure, StockMovementPage, StockResult } from '@/lib/crm/stock/contract';
import {
    foldDeliveryReference,
    orderNumberOfReference,
    planStockMovement,
    readStockMovement,
    type CrmStockRefusalReason,
    type PlanLink,
    type StockMovement,
} from '@/lib/crm/stock/movements';
import { stockAdapterFor } from '@/lib/crm/stock/resolve';
import { assertCrm, recordDenial } from './policy';
import { appendTimeline } from './records';
import { sha256Of } from './invoice-intents';
import { salesOrderReference } from './order-policy';
import { readStockConnectionInUse, syntheticStockSourceFor, type CrmStockReadOutcome } from './stock-connections';
import { assertStockRefreshActive } from './stock-availability';
import { readOrderLineTotalsInTx } from './stock-fulfilment';

/** Pages one read takes at most; more waits for the next read. */
export const CRM_STOCK_REFRESH_PAGES_MAX = 10;
/** Movements asked per page. */
export const CRM_STOCK_REFRESH_PAGE_SIZE = 50;

export interface CrmStockRefreshResult {
    /** The connection read, or null when the workspace has none in use. */
    connectionId: string | null;
    /**
     * How the read ended: one of the recorded outcomes, `NO_CONNECTION`, or
     * `CONNECTION_STOPPED` when the connection was stopped during the read
     * (nothing more is recorded on it).
     */
    outcome: CrmStockReadOutcome | 'NO_CONNECTION' | 'CONNECTION_STOPPED';
    /** The provider's failure, on `PROVIDER_FAILED`. */
    failure: StockFailure | null;
    /** Movements read from the provider. */
    read: number;
    applied: number;
    rejected: number;
    replayed: number;
    sourceChanged: number;
    /** Whether an expired cursor made the read start again from the beginning. */
    restarted: boolean;
    readAt: Date;
}

type MovementOutcome = 'APPLIED' | 'REJECTED' | 'REPLAYED' | 'SOURCE_CHANGED' | 'STOPPED';

/** Members of a raw movement as hashed: dates as ISO text, so the hash is of what was read. */
function hashable(value: unknown): unknown {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (Array.isArray(value)) return value.map(hashable);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, hashable(v)]));
    }
    return value === undefined ? null : value;
}

/** A hash of a movement as the provider sent it. */
export function stockSourceHash(raw: RawStockMovement): string {
    return sha256Of(hashable({
        sourceId: raw.sourceId,
        kind: raw.kind,
        orderReference: raw.orderReference,
        deliveryReference: raw.deliveryReference,
        occurredAt: raw.occurredAt,
        lines: raw.lines,
    }));
}

async function advisoryLock(db: PrismaTx, key: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
}

const orderSelect = { id: true, revisionId: true, accountId: true, orderNumber: true, status: true, version: true } as const;
type MirrorOrder = Prisma.CrmSalesOrderGetPayload<{ select: typeof orderSelect }>;

type ReadableWrite =
    | { movement: StockMovement; state: 'APPLIED'; targets: number[]; toStatus: CrmSalesOrderStatus }
    | { movement: StockMovement; state: 'REJECTED'; reason: CrmStockRefusalReason };

/** Write one movement read from the provider, in its own transaction. */
async function mirrorMovement(
    ctx: RequestContext,
    actorUserId: string,
    connectionId: string,
    raw: RawStockMovement,
    sourceId: string,
): Promise<MovementOutcome> {
    const sourceHash = stockSourceHash(raw);
    const read = readStockMovement(raw);
    return runInTenantContext(ctx, async (db) => {
        await advisoryLock(db, `crm-stock-refresh:${ctx.tenantId}:${connectionId}`);
        const connection = await db.crmStockConnection.findFirst({
            where: { tenantId: ctx.tenantId, id: connectionId },
            select: { disabledAt: true },
        });
        if (!connection || connection.disabledAt) return 'STOPPED';

        const kept = await db.crmStockMovement.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, sourceId },
            select: { id: true, sourceHash: true },
        });
        if (kept) {
            if (kept.sourceHash === sourceHash) return 'REPLAYED';
            await logEvent(db, ctx, {
                action: 'CRM_STOCK_MOVEMENT_SOURCE_CHANGED',
                entityType: 'CrmStockMovement',
                entityId: kept.id,
                details: 'The stock system sent a movement again with other content; the first reading stands',
                detailsJson: { category: 'custom', event: 'crm_stock_movement_source_changed', connectionId, sourceHash },
            });
            return 'SOURCE_CHANGED';
        }

        const reference = read.ok ? read.movement.orderReference : read.orderReference;
        const number = reference ? orderNumberOfReference(reference) : null;
        let order: MirrorOrder | null = number
            ? await db.crmSalesOrder.findFirst({ where: { tenantId: ctx.tenantId, orderNumber: number }, select: orderSelect })
            : null;

        if (!read.ok) {
            const movement = await db.crmStockMovement.create({
                data: {
                    tenantId: ctx.tenantId,
                    connectionId,
                    sourceId,
                    sourceHash,
                    kind: null,
                    state: 'REJECTED',
                    reasonCode: 'UNREADABLE',
                    orderReference: reference ?? '-',
                    orderId: order?.id ?? null,
                    deliveryReference: null,
                    occurredAt: read.occurredAt ?? new Date(),
                },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'CRM_STOCK_MOVEMENT_REJECTED',
                entityType: 'CrmStockMovement',
                entityId: movement.id,
                details: 'A movement from the stock system was not in the documented shape',
                detailsJson: { category: 'custom', event: 'crm_stock_movement_rejected', connectionId, orderId: order?.id ?? null, reasonCode: 'UNREADABLE' },
            });
            return 'REJECTED';
        }

        if (order) {
            // The revision's finance lock (a cancellation takes it), then the
            // order's row, then its stock lock (the line trigger takes it):
            // the order is read again under all three.
            await advisoryLock(db, `crm-invoice-intent:${ctx.tenantId}:${order.revisionId}`);
            await db.$queryRawUnsafe('SELECT "id" FROM "CrmSalesOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, order.id);
            await advisoryLock(db, `crm-stock-order:${ctx.tenantId}:${order.id}`);
            order = await db.crmSalesOrder.findFirst({ where: { tenantId: ctx.tenantId, id: order.id }, select: orderSelect });
        }
        const write = await planWrite(db, ctx, connectionId, read.movement, order);
        return writeReadable(db, ctx, actorUserId, connectionId, sourceHash, order, write);
    });
}

/** What a readable movement does, from the order as it stands under its locks. */
async function planWrite(
    db: PrismaTx,
    ctx: RequestContext,
    connectionId: string,
    movement: StockMovement,
    order: MirrorOrder | null,
): Promise<ReadableWrite> {
    if (!order) {
        const plan = planStockMovement(movement, null, [], { totals: new Map(), deliveryReferences: new Set(), sourceIds: new Set() });
        return { movement, state: 'REJECTED', reason: plan.state === 'REJECTED' ? plan.reason : 'UNKNOWN_ORDER' };
    }
    const lines = await db.crmSalesOrderLine.findMany({
        where: { tenantId: ctx.tenantId, orderId: order.id },
        orderBy: { position: 'asc' },
        take: 100,
        select: { position: true, productId: true, unitLabel: true, quantity: true },
    });
    const productIds = [...new Set(lines.map((l) => l.productId).filter((p): p is string => p !== null))];
    const itemIds = [...new Set(movement.lines.map((l) => l.externalItemId))];
    const [links, totals, priorReferences, sameSource] = await Promise.all([
        db.crmStockItemLink.findMany({
            where: {
                tenantId: ctx.tenantId,
                connectionId,
                state: 'EFFECTIVE',
                OR: [{ productId: { in: productIds } }, { externalItemId: { in: itemIds } }],
            },
            take: 200,
            select: { externalItemId: true, providerUnitCode: true, productId: true, unitLabel: true },
        }),
        readOrderLineTotalsInTx(db, ctx.tenantId, order.id),
        db.crmStockMovement.findMany({
            where: { tenantId: ctx.tenantId, orderId: order.id, state: 'APPLIED', deliveryReference: { not: null } },
            take: 1000,
            select: { kind: true, deliveryReference: true },
        }),
        // The same movement read through another connection (P10.H): asked
        // exactly, by its source id, so no cap on the order's history can hide it.
        db.crmStockMovement.findFirst({
            where: { tenantId: ctx.tenantId, orderId: order.id, state: 'APPLIED', kind: movement.kind, sourceId: movement.sourceId },
            select: { kind: true, sourceId: true },
        }),
    ]);
    const prior = {
        totals,
        deliveryReferences: new Set(priorReferences.map((m) => `${m.kind}:${foldDeliveryReference(m.deliveryReference ?? '')}`)),
        sourceIds: new Set(sameSource ? [`${sameSource.kind}:${sameSource.sourceId}`] : []),
    };
    const plan = planStockMovement(movement, { status: order.status, lines }, links satisfies PlanLink[], prior);
    return plan.state === 'APPLIED'
        ? { movement, state: 'APPLIED', targets: plan.targets, toStatus: plan.toStatus }
        : { movement, state: 'REJECTED', reason: plan.reason };
}

async function writeReadable(
    db: PrismaTx,
    ctx: RequestContext,
    actorUserId: string,
    connectionId: string,
    sourceHash: string,
    order: MirrorOrder | null,
    write: ReadableWrite,
): Promise<MovementOutcome> {
    const { movement } = write;
    const created = await db.crmStockMovement.create({
        data: {
            tenantId: ctx.tenantId,
            connectionId,
            sourceId: movement.sourceId,
            sourceHash,
            kind: movement.kind,
            state: write.state,
            reasonCode: write.state === 'REJECTED' ? write.reason : null,
            orderReference: movement.orderReference,
            orderId: order?.id ?? null,
            deliveryReference: movement.deliveryReference,
            occurredAt: movement.occurredAt,
        },
        select: { id: true },
    });
    await db.crmStockMovementLine.createMany({
        data: movement.lines.map((line, i) => ({
            tenantId: ctx.tenantId,
            movementId: created.id,
            position: line.position,
            externalItemId: line.externalItemId,
            unitCode: line.unitCode,
            quantity: line.quantity,
            warehouseCode: line.warehouseCode,
            lotCode: line.lotCode,
            orderLinePosition: write.state === 'APPLIED' ? write.targets[i] : null,
        })),
    });

    if (write.state === 'REJECTED' || !order) {
        await logEvent(db, ctx, {
            action: 'CRM_STOCK_MOVEMENT_REJECTED',
            entityType: 'CrmStockMovement',
            entityId: created.id,
            details: 'A movement from the stock system was not counted on a sales order',
            detailsJson: {
                category: 'custom',
                event: 'crm_stock_movement_rejected',
                connectionId,
                orderId: order?.id ?? null,
                kind: movement.kind,
                reasonCode: write.state === 'REJECTED' ? write.reason : null,
            },
        });
        return 'REJECTED';
    }

    const { toStatus } = write;
    let toVersion = order.version;
    if (toStatus !== order.status) {
        const moved = await db.crmSalesOrder.updateMany({
            where: { id: order.id, tenantId: ctx.tenantId, version: order.version, status: order.status },
            data: { status: toStatus, statusChangedAt: new Date(), version: { increment: 1 } },
        });
        if (moved.count === 0) throw internal('A sales order moved while its stock lock was held');
        toVersion = order.version + 1;
        const commandId = `stock:${connectionId}:${movement.sourceId}`;
        await db.crmSalesOrderEvent.create({
            data: {
                tenantId: ctx.tenantId,
                orderId: order.id,
                kind: 'FULFILMENT',
                fromStatus: order.status,
                toStatus,
                toVersion,
                movementId: created.id,
                actorUserId,
                commandId,
                commandFingerprint: sha256Of({ scope: 'FULFILMENT', commandId, sourceHash }),
            },
        });
    }
    await appendTimeline(db, ctx, {
        kind: movement.kind === 'DELIVERY' ? 'ORDER_DELIVERED' : 'ORDER_RETURNED',
        accountId: order.accountId,
        data: {
            orderId: order.id,
            orderNumber: order.orderNumber,
            orderReference: salesOrderReference(order.orderNumber),
            movementId: created.id,
            lineCount: movement.lines.length,
            occurredAt: movement.occurredAt.toISOString(),
            toStatus,
        },
    });
    await logEvent(db, ctx, {
        action: 'CRM_STOCK_MOVEMENT_APPLIED',
        entityType: 'CrmStockMovement',
        entityId: created.id,
        details: movement.kind === 'DELIVERY' ? 'A delivery from the stock system counted on a sales order' : 'A return from the stock system counted on a sales order',
        detailsJson: {
            category: 'custom',
            event: 'crm_stock_movement_applied',
            connectionId,
            orderId: order.id,
            kind: movement.kind,
            fromStatus: order.status,
            toStatus,
            toVersion,
        },
    });
    return 'APPLIED';
}

/** Refuse a read of the stock system to anybody but a person who works deals, recorded. */
async function assertStockReader(ctx: RequestContext): Promise<string> {
    await assertCrm(ctx, 'view', 'CrmStockMovement', '-');
    await assertCrm(ctx, 'deals_manage', 'CrmStockMovement', '-');
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, 'CrmStockMovement', '-', 'CRM_STOCK_NEEDS_A_PERSON');
        throw forbidden('The stock system is read for a person, not a key.', { reason: 'CRM_STOCK_NEEDS_A_PERSON' });
    }
    return ctx.userId;
}

/** Record a read's time and outcome on the connection without moving its cursor. */
async function recordOutcome(ctx: RequestContext, connectionId: string, outcome: CrmStockReadOutcome, at: Date): Promise<void> {
    await runInTenantContext(ctx, (db) => db.crmStockConnection.updateMany({
        where: { tenantId: ctx.tenantId, id: connectionId, disabledAt: null },
        data: { movementsReadAt: at, movementsReadOutcome: outcome },
    }));
}

/**
 * Read the stock provider's deliveries and returns from the connection's
 * cursor and mirror them onto the sales orders they name.
 */
export async function refreshCrmStockMovements(ctx: RequestContext): Promise<CrmStockRefreshResult> {
    const actorUserId = await assertStockReader(ctx);
    assertStockRefreshActive();
    const readAt = new Date();
    const result: CrmStockRefreshResult = {
        connectionId: null,
        outcome: 'NO_CONNECTION',
        failure: null,
        read: 0,
        applied: 0,
        rejected: 0,
        replayed: 0,
        sourceChanged: 0,
        restarted: false,
        readAt,
    };
    const connection = await runInTenantContext(ctx, (db) => readStockConnectionInUse(db, ctx.tenantId));
    if (!connection) return result;
    result.connectionId = connection.id;
    const adapter = stockAdapterFor(ctx, connection, syntheticStockSourceFor(ctx, connection.id));

    let stored = connection.movementCursor;
    let from = stored;
    let pages = 0;
    while (pages < CRM_STOCK_REFRESH_PAGES_MAX) {
        let answer: StockResult<StockMovementPage>;
        try {
            answer = await adapter.listMovements(from, CRM_STOCK_REFRESH_PAGE_SIZE);
        } catch {
            answer = { ok: false, failure: 'UNAVAILABLE' };
        }
        if (!answer.ok) {
            if (answer.failure === 'CURSOR_EXPIRED' && from !== null && !result.restarted) {
                result.restarted = true;
                from = null;
                continue;
            }
            result.outcome = 'PROVIDER_FAILED';
            result.failure = answer.failure;
            await recordOutcome(ctx, connection.id, 'PROVIDER_FAILED', readAt);
            return result;
        }

        for (const raw of answer.value.movements) {
            const read = readStockMovement(raw);
            const sourceId = read.ok ? read.movement.sourceId : read.sourceId;
            if (sourceId === null) {
                result.outcome = 'UNREADABLE_SOURCE';
                await recordOutcome(ctx, connection.id, 'UNREADABLE_SOURCE', readAt);
                return result;
            }
            result.read += 1;
            const outcome = await mirrorMovement(ctx, actorUserId, connection.id, raw, sourceId);
            if (outcome === 'STOPPED') {
                result.read -= 1;
                result.outcome = 'CONNECTION_STOPPED';
                return result;
            }
            if (outcome === 'APPLIED') result.applied += 1;
            else if (outcome === 'REJECTED') result.rejected += 1;
            else if (outcome === 'REPLAYED') result.replayed += 1;
            else result.sourceChanged += 1;
        }

        const next: CrmStockReadOutcome = answer.value.more ? 'MORE_TO_READ' : 'CAUGHT_UP';
        const moved = await runInTenantContext(ctx, (db) => db.crmStockConnection.updateMany({
            where: { tenantId: ctx.tenantId, id: connection.id, disabledAt: null, movementCursor: stored },
            data: { movementCursor: answer.value.nextCursor, movementsReadAt: readAt, movementsReadOutcome: next },
        }));
        if (moved.count === 0) {
            result.outcome = 'CURSOR_MOVED';
            return result;
        }
        stored = answer.value.nextCursor;
        from = stored;
        pages += 1;
        result.outcome = next;
        if (!answer.value.more) return result;
    }
    return result;
}
