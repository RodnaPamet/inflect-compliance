/**
 * CRM's stock connection (Inflect Business P10.2): the stock system CRM reads
 * for availability and for the deliveries and returns it mirrors onto sales
 * orders. At most ONE connection is in use per workspace (partial unique):
 * the authoritative source. Switching provider is stopping one connection and
 * starting another; what the first mirrored stays, under its own source ids.
 *
 * SYNTHETIC answers in process from CRM's fixture tables
 * (`src/lib/crm/stock/synthetic.ts`). ERP_INVENTORY (P25.3c) is the workspace's
 * own ERP stock, offered only while its brake is off and the workspace holds
 * both modules (`offeredStockProviders`): it cannot be added or used again
 * otherwise, and one in use then reads nothing. Each real stock system is a new
 * sub-processor with its own notice window, added at `stockAdapterFor`. A
 * connection holds no credential, and CRM writes nothing to the stock system:
 * no reservation, movement, adjustment or valuation.
 *
 * A connection is a stock manager's (`assertCrmStockManager`: a person
 * holding `crm.team_manage`, never a key). Every change names the version
 * read (409 `CRM_STALE_VERSION`); reading the provider moves no version, so
 * background reads never make a manager's page stale (trigger
 * `crm_stock_connection_guard`).
 */
import type { CrmStockProvider, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { nameKey } from '@/lib/crm/normalize';
import { CRM_STOCK_PROVIDERS, type CrmStockProviderName } from '@/lib/crm/stock/contract';
import { offeredStockProviders } from '@/lib/crm/stock/resolve';
import type { SyntheticStockBalance, SyntheticStockSource } from '@/lib/crm/stock/synthetic';
import { assertCrmStockManager, isRecordId } from './policy';
import { staleVersion } from './records';
import { escapeLike } from '@/lib/db/like-text';

export const CRM_STOCK_LABEL_MAX = 80;
/** The most stock connections one workspace keeps, stopped ones included. */
export const CRM_STOCK_CONNECTIONS_MAX = 20;
/** How the last read of the provider's movements ended. A CHECK holds the same list. */
export const CRM_STOCK_READ_OUTCOMES = ['CAUGHT_UP', 'MORE_TO_READ', 'PROVIDER_FAILED', 'UNREADABLE_SOURCE', 'CURSOR_MOVED'] as const;
export type CrmStockReadOutcome = (typeof CRM_STOCK_READ_OUTCOMES)[number];

export const stockConnectionSelect = {
    id: true,
    provider: true,
    connectionLabel: true,
    movementCursor: true,
    movementsReadAt: true,
    movementsReadOutcome: true,
    disabledAt: true,
    disabledByUserId: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} as const;

export type StockConnectionRow = Prisma.CrmStockConnectionGetPayload<{ select: typeof stockConnectionSelect }>;

export interface CrmStockConnectionView {
    id: string;
    provider: CrmStockProvider;
    connectionLabel: string;
    /** When the provider's deliveries and returns were last read, and how that ended. */
    movementsReadAt: Date | null;
    movementsReadOutcome: CrmStockReadOutcome | null;
    disabledAt: Date | null;
    disabledByUserId: string | null;
    version: number;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
    /** Products linked to an item on it now. */
    linkCount: number;
    /** Deliveries and returns read from it: counted on an order, and refused. */
    movementCounts: { applied: number; rejected: number };
}

export interface CrmStockConnectionDetail extends CrmStockConnectionView {
    /** Whether the workspace may read its provider now; when not, every read of it fails and nothing new is mirrored. */
    providerOffered: boolean;
    can: {
        edit: boolean;
        /** Whether it can be used again now (no other connection in use, and its provider still offered). */
        resume: boolean;
        link: boolean;
    };
}

function outcomeOf(value: string | null): CrmStockReadOutcome | null {
    return value !== null && (CRM_STOCK_READ_OUTCOMES as readonly string[]).includes(value) ? (value as CrmStockReadOutcome) : null;
}

async function countsFor(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, { linkCount: number; applied: number; rejected: number }>> {
    const counts = new Map<string, { linkCount: number; applied: number; rejected: number }>();
    for (const id of ids) counts.set(id, { linkCount: 0, applied: 0, rejected: 0 });
    if (ids.length === 0) return counts;
    const [links, movements] = await Promise.all([
        db.crmStockItemLink.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, connectionId: { in: [...ids] }, state: 'EFFECTIVE' },
            _count: { _all: true },
        }),
        db.crmStockMovement.groupBy({
            by: ['connectionId', 'state'],
            where: { tenantId: ctx.tenantId, connectionId: { in: [...ids] } },
            _count: { _all: true },
        }),
    ]);
    for (const l of links) counts.get(l.connectionId)!.linkCount = l._count._all;
    for (const m of movements) {
        const c = counts.get(m.connectionId)!;
        if (m.state === 'APPLIED') c.applied = m._count._all;
        else c.rejected = m._count._all;
    }
    return counts;
}

function toView(row: StockConnectionRow, c: { linkCount: number; applied: number; rejected: number }): CrmStockConnectionView {
    return {
        id: row.id,
        provider: row.provider,
        connectionLabel: row.connectionLabel,
        movementsReadAt: row.movementsReadAt,
        movementsReadOutcome: outcomeOf(row.movementsReadOutcome),
        disabledAt: row.disabledAt,
        disabledByUserId: row.disabledByUserId,
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        linkCount: c.linkCount,
        movementCounts: { applied: c.applied, rejected: c.rejected },
    };
}

async function detailInTx(
    db: PrismaTx,
    ctx: RequestContext,
    row: StockConnectionRow,
    offered: readonly CrmStockProviderName[],
): Promise<CrmStockConnectionDetail> {
    const [counts, inUse] = await Promise.all([
        countsFor(db, ctx, [row.id]),
        db.crmStockConnection.findFirst({ where: { tenantId: ctx.tenantId, disabledAt: null }, select: { id: true } }),
    ]);
    return {
        ...toView(row, counts.get(row.id)!),
        providerOffered: offered.includes(row.provider),
        can: {
            edit: true,
            resume: row.disabledAt !== null && inUse === null && offered.includes(row.provider),
            link: row.disabledAt === null,
        },
    };
}

/** A connection of this workspace, or 404. */
export async function readStockConnection(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<StockConnectionRow> {
    if (!isRecordId(connectionId)) throw notFound('Stock connection not found.', { reason: 'CRM_STOCK_CONNECTION_NOT_FOUND' });
    const row = await db.crmStockConnection.findFirst({ where: { id: connectionId, tenantId: ctx.tenantId }, select: stockConnectionSelect });
    if (!row) throw notFound('Stock connection not found.', { reason: 'CRM_STOCK_CONNECTION_NOT_FOUND' });
    return row;
}

/** The workspace's connection in use, or null. */
export async function readStockConnectionInUse(db: PrismaTx, tenantId: string): Promise<StockConnectionRow | null> {
    return db.crmStockConnection.findFirst({ where: { tenantId, disabledAt: null }, select: stockConnectionSelect });
}

/** Refuse a connection that is no longer in use. */
export function assertStockConnectionInUse(row: StockConnectionRow): void {
    if (row.disabledAt) {
        throw new ConflictError('This stock connection is not in use.', { reason: 'CRM_STOCK_CONNECTION_STOPPED' });
    }
}

/** The synthetic provider's stock for a connection, kept by CRM in its fixture tables. */
export function syntheticStockSourceFor(ctx: RequestContext, connectionId: string): SyntheticStockSource {
    return {
        balances: ({ itemIds, search, afterItemId, take }) =>
            runInTenantContext(ctx, async (db) => {
                const where: Prisma.CrmStockFixtureBalanceWhereInput = { tenantId: ctx.tenantId, connectionId };
                if (itemIds) where.externalItemId = { in: [...itemIds] };
                else if (afterItemId) where.externalItemId = { gt: afterItemId };
                if (!itemIds && search) {
                    where.OR = [
                        { externalItemId: { contains: escapeLike(search), mode: 'insensitive' } },
                        { itemLabel: { contains: escapeLike(search), mode: 'insensitive' } },
                    ];
                }
                const rows = await db.crmStockFixtureBalance.findMany({
                    where,
                    orderBy: [{ externalItemId: 'asc' }, { warehouseCode: 'asc' }, { id: 'asc' }],
                    take: Math.min(Math.max(take, 1), 5000),
                });
                return rows.map((r): SyntheticStockBalance => ({
                    externalItemId: r.externalItemId,
                    itemLabel: r.itemLabel,
                    unitCode: r.unitCode,
                    warehouseCode: r.warehouseCode,
                    lotCode: r.lotCode,
                    onHand: r.onHand,
                    reserved: r.reserved,
                    sourceTime: r.sourceTime,
                }));
            }),
        movements: (afterSeq, take) =>
            runInTenantContext(ctx, async (db) => {
                const [rows, first] = await Promise.all([
                    db.crmStockFixtureMovement.findMany({
                        where: { tenantId: ctx.tenantId, connectionId, seq: { gt: afterSeq } },
                        orderBy: { seq: 'asc' },
                        take,
                    }),
                    db.crmStockFixtureMovement.aggregate({ where: { tenantId: ctx.tenantId, connectionId }, _min: { seq: true } }),
                ]);
                return {
                    movements: rows.map((r) => ({
                        seq: r.seq,
                        sourceId: r.sourceId,
                        movementKind: r.movementKind,
                        orderReference: r.orderReference,
                        deliveryReference: r.deliveryReference,
                        occurredAt: r.occurredAt,
                        lines: r.linesJson,
                    })),
                    firstSeq: first._min.seq ?? null,
                };
            }),
    };
}

function labelField(value: unknown): { label: string; key: string } {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    if (label.length > CRM_STOCK_LABEL_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field: 'connectionLabel', max: CRM_STOCK_LABEL_MAX });
    }
    const key = nameKey(label);
    if (!key) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    return { label, key };
}

const LABEL_TAKEN = () =>
    new ConflictError('Another stock connection has that name.', { reason: 'CRM_STOCK_LABEL_TAKEN', field: 'connectionLabel' });
const IN_USE = (connectionId: string) =>
    new ConflictError('Another stock connection is in use: stop it first.', { reason: 'CRM_STOCK_CONNECTION_IN_USE', connectionId });

function uniqueTarget(err: unknown): string | null {
    if (typeof err !== 'object' || err === null || (err as { code?: unknown }).code !== 'P2002') return null;
    const target = (err as { meta?: { target?: unknown } }).meta?.target;
    return Array.isArray(target) ? target.join(',') : typeof target === 'string' ? target : 'unknown';
}

/** Turns the database's one-in-use and label refusals into the answers a person reads. */
async function mapUniqueViolation(ctx: RequestContext, err: unknown): Promise<never> {
    const target = uniqueTarget(err);
    if (target === null) throw err;
    if (target.includes('connectionLabelKey')) throw LABEL_TAKEN();
    const inUse = await runInTenantContext(ctx, (db) => readStockConnectionInUse(db, ctx.tenantId));
    throw IN_USE(inUse?.id ?? '-');
}

const NOT_OFFERED = () =>
    new ConflictError('This workspace cannot use that stock system now.', { reason: 'CRM_STOCK_PROVIDER_NOT_OFFERED', field: 'provider' });

export interface CrmStockConnectionList {
    connections: CrmStockConnectionView[];
    /** The stock systems the workspace may connect now. */
    offeredProviders: CrmStockProviderName[];
}

/** The workspace's stock connections, the one in use first, then by name. */
export async function listCrmStockConnections(ctx: RequestContext): Promise<CrmStockConnectionList> {
    await assertCrmStockManager(ctx, 'CrmStockConnection');
    const offeredProviders = await offeredStockProviders(ctx);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmStockConnection.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ connectionLabel: 'asc' }, { id: 'asc' }],
            take: CRM_STOCK_CONNECTIONS_MAX,
            select: stockConnectionSelect,
        });
        const counts = await countsFor(db, ctx, rows.map((r) => r.id));
        const views = rows.map((r) => toView(r, counts.get(r.id)!));
        views.sort((a, b) => Number(a.disabledAt !== null) - Number(b.disabledAt !== null));
        return { connections: views, offeredProviders };
    });
}

/** One connection, with what the caller may do. */
export async function getCrmStockConnection(ctx: RequestContext, connectionId: string): Promise<CrmStockConnectionDetail> {
    await assertCrmStockManager(ctx, 'CrmStockConnection', connectionId);
    const offered = await offeredStockProviders(ctx);
    return runInTenantContext(ctx, async (db) => detailInTx(db, ctx, await readStockConnection(db, ctx, connectionId), offered));
}

export interface CreateCrmStockConnectionInput {
    provider: string;
    connectionLabel: string;
}

/** A stock manager connects the stock system: a provider and a label. Refused while another is in use. */
export async function createCrmStockConnection(ctx: RequestContext, input: CreateCrmStockConnectionInput): Promise<CrmStockConnectionDetail> {
    await assertCrmStockManager(ctx, 'CrmStockConnection');
    if (!(CRM_STOCK_PROVIDERS as readonly string[]).includes(input.provider)) {
        throw badRequest('That is not a stock provider.', { reason: 'CRM_STOCK_PROVIDER_INVALID', field: 'provider' });
    }
    const provider = input.provider as CrmStockProvider;
    const offered = await offeredStockProviders(ctx);
    if (!offered.includes(provider)) throw NOT_OFFERED();
    const { label, key } = labelField(input.connectionLabel);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const count = await db.crmStockConnection.count({ where: { tenantId: ctx.tenantId } });
            if (count >= CRM_STOCK_CONNECTIONS_MAX) {
                throw new ConflictError('This workspace keeps no more stock connections.', {
                    reason: 'CRM_STOCK_CONNECTIONS_FULL',
                    max: CRM_STOCK_CONNECTIONS_MAX,
                });
            }
            const inUse = await readStockConnectionInUse(db, ctx.tenantId);
            if (inUse) throw IN_USE(inUse.id);
            if (await db.crmStockConnection.findFirst({ where: { tenantId: ctx.tenantId, connectionLabelKey: key }, select: { id: true } })) {
                throw LABEL_TAKEN();
            }
            const row = await db.crmStockConnection.create({
                data: { tenantId: ctx.tenantId, provider, connectionLabel: label, connectionLabelKey: key, createdByUserId: ctx.userId as string },
                select: stockConnectionSelect,
            });
            await logEvent(db, ctx, {
                action: 'CRM_STOCK_CONNECTION_CREATED',
                entityType: 'CrmStockConnection',
                entityId: row.id,
                details: 'Stock connection added',
                detailsJson: { category: 'custom', event: 'crm_stock_connection_created', provider },
            });
            return detailInTx(db, ctx, row, offered);
        });
    } catch (err) {
        return mapUniqueViolation(ctx, err);
    }
}

export interface UpdateCrmStockConnectionInput {
    expectedVersion: number;
    connectionLabel?: string;
    /** true stops using it (links and what it mirrored stay); false uses it again. */
    disabled?: boolean;
}

/** A stock manager renames, stops or uses a connection again, naming the version read. */
export async function updateCrmStockConnection(
    ctx: RequestContext,
    connectionId: string,
    input: UpdateCrmStockConnectionInput,
): Promise<CrmStockConnectionDetail> {
    await assertCrmStockManager(ctx, 'CrmStockConnection', connectionId);
    if (typeof input.expectedVersion !== 'number' || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    const label = input.connectionLabel !== undefined ? labelField(input.connectionLabel) : null;
    const offered = await offeredStockProviders(ctx);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const before = await readStockConnection(db, ctx, connectionId);
            if (before.version !== input.expectedVersion) throw staleVersion('CrmStockConnection', before.version);
            const data: Prisma.CrmStockConnectionUpdateManyMutationInput = {};
            const changed: string[] = [];
            if (label && label.label !== before.connectionLabel) {
                const taken = await db.crmStockConnection.findFirst({
                    where: { tenantId: ctx.tenantId, connectionLabelKey: label.key, id: { not: connectionId } },
                    select: { id: true },
                });
                if (taken) throw LABEL_TAKEN();
                data.connectionLabel = label.label;
                data.connectionLabelKey = label.key;
                changed.push('connectionLabel');
            }
            if (input.disabled === true && before.disabledAt === null) {
                data.disabledAt = new Date();
                data.disabledByUserId = ctx.userId as string;
                changed.push('disabled');
            } else if (input.disabled === false && before.disabledAt !== null) {
                if (!offered.includes(before.provider)) throw NOT_OFFERED();
                const inUse = await readStockConnectionInUse(db, ctx.tenantId);
                if (inUse) throw IN_USE(inUse.id);
                data.disabledAt = null;
                data.disabledByUserId = null;
                changed.push('disabled');
            }
            if (changed.length === 0) return detailInTx(db, ctx, before, offered);
            const moved = await db.crmStockConnection.updateMany({
                where: { id: connectionId, tenantId: ctx.tenantId, version: input.expectedVersion },
                data: { ...data, version: { increment: 1 } },
            });
            if (moved.count === 0) throw staleVersion('CrmStockConnection', before.version);
            const after = await readStockConnection(db, ctx, connectionId);
            await logEvent(db, ctx, {
                action: 'CRM_STOCK_CONNECTION_UPDATED',
                entityType: 'CrmStockConnection',
                entityId: connectionId,
                details: 'Stock connection changed',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_stock_connection_updated',
                    changedFields: changed,
                    disabled: after.disabledAt !== null,
                },
            });
            return detailInTx(db, ctx, after, offered);
        });
    } catch (err) {
        return mapUniqueViolation(ctx, err);
    }
}
