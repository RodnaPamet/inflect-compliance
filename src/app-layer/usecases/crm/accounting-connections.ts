/**
 * CRM's accounting connections (Inflect Business P07.2): the books finance
 * connects CRM to, each a provider and finance's own label. A connection
 * holds no credential, because this deployment collects none, and contacts
 * no live book: the synthetic test company (FIXTURE) answers in-process in
 * the provider's documented shapes, and a real provider (NULA) answers every
 * read "not reachable" (`src/lib/crm/accounting/`).
 *
 * A CAPABILITY CHECK reads the book (customers and a second page, one
 * customer back, items, templates, an invoice number that cannot exist) and
 * records each result. Issuing invoices through a connection
 * (`writesEnabled`, used from P07.3) starts off and is turned on only on the
 * synthetic test company, after a check that passed in the last 24 hours,
 * while the connection is in use; a CHECK holds the same rule. A check that
 * no longer passes turns writes off in the same write. Disabling a
 * connection turns writes off and keeps its links.
 *
 * Everything here is a finance reviewer's: a person holding
 * `crm.finance_review`, never a key. Every change names the version read
 * (409 `CRM_STALE_VERSION`).
 */
import type { CrmAccountingProvider, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { nameKey } from '@/lib/crm/normalize';
import {
    CRM_ACCOUNTING_CHECK_CODES,
    CRM_ACCOUNTING_CHECK_IDS,
    CRM_ACCOUNTING_CHECK_OUTCOMES,
    CRM_ACCOUNTING_OPEN_QUESTIONS,
    runCapabilityCheck,
    writesRefusal,
    type CrmAccountingCheckOutcome,
    type CrmAccountingCheckResult,
} from '@/lib/crm/accounting/capabilities';
import { ACCOUNTING_FAILURES } from '@/lib/crm/accounting/contract';
import { accountingAdapterFor } from '@/lib/crm/accounting/resolve';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { staleVersion } from './records';

export const CRM_ACCOUNTING_PROVIDERS = ['FIXTURE', 'NULA'] as const satisfies readonly CrmAccountingProvider[];
export const CRM_ACCOUNTING_LABEL_MAX = 80;
/** The most connections one workspace keeps. */
export const CRM_ACCOUNTING_CONNECTIONS_MAX = 20;

export const connectionSelect = {
    id: true,
    provider: true,
    connectionLabel: true,
    writesEnabled: true,
    capabilityCheckedAt: true,
    capabilityCheckedByUserId: true,
    capabilityOutcome: true,
    capabilityResultsJson: true,
    disabledAt: true,
    disabledByUserId: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} as const;

export type ConnectionRow = Prisma.CrmAccountingConnectionGetPayload<{ select: typeof connectionSelect }>;

export interface CrmAccountingCapabilityView {
    checkedAt: Date;
    checkedByUserId: string;
    outcome: CrmAccountingCheckOutcome;
    results: CrmAccountingCheckResult[];
}

export interface CrmAccountingConnectionView {
    id: string;
    provider: CrmAccountingProvider;
    connectionLabel: string;
    writesEnabled: boolean;
    capability: CrmAccountingCapabilityView | null;
    disabledAt: Date | null;
    disabledByUserId: string | null;
    version: number;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
    /** How many customers and items are linked on it now. */
    linkCounts: { customers: number; items: number };
}

export interface CrmAccountingConnectionDetail extends CrmAccountingConnectionView {
    /** What stays to be settled in an authorized test company before its writes could be turned on. */
    openQuestions: readonly string[];
    can: {
        edit: boolean;
        check: boolean;
        /** Whether writes could be turned on now, and why not. */
        enableWrites: { allowed: boolean; reason: string | null };
    };
}

const CHECK_IDS = new Set<string>(CRM_ACCOUNTING_CHECK_IDS);
const CHECK_OUTCOMES = new Set<string>(CRM_ACCOUNTING_CHECK_OUTCOMES);
const CHECK_CODES = new Set<string>([...CRM_ACCOUNTING_CHECK_CODES, ...ACCOUNTING_FAILURES]);

/** The stored results, re-read strictly: anything unrecognised is dropped rather than shown. */
function readResults(value: Prisma.JsonValue | null): CrmAccountingCheckResult[] {
    if (!Array.isArray(value)) return [];
    const results: CrmAccountingCheckResult[] = [];
    for (const entry of value) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
        const { checkId, outcome, code } = entry as Record<string, unknown>;
        if (typeof checkId !== 'string' || !CHECK_IDS.has(checkId)) continue;
        if (typeof outcome !== 'string' || !CHECK_OUTCOMES.has(outcome)) continue;
        if (code !== null && (typeof code !== 'string' || !CHECK_CODES.has(code))) continue;
        results.push({ checkId, outcome, code } as CrmAccountingCheckResult);
    }
    return results;
}

export function toConnectionView(row: ConnectionRow, linkCounts: { customers: number; items: number }): CrmAccountingConnectionView {
    return {
        id: row.id,
        provider: row.provider,
        connectionLabel: row.connectionLabel,
        writesEnabled: row.writesEnabled,
        capability:
            row.capabilityCheckedAt && row.capabilityCheckedByUserId && row.capabilityOutcome
                ? {
                      checkedAt: row.capabilityCheckedAt,
                      checkedByUserId: row.capabilityCheckedByUserId,
                      outcome: row.capabilityOutcome as CrmAccountingCheckOutcome,
                      results: readResults(row.capabilityResultsJson),
                  }
                : null,
        disabledAt: row.disabledAt,
        disabledByUserId: row.disabledByUserId,
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        linkCounts,
    };
}

async function linkCountsFor(db: PrismaTx, ctx: RequestContext, connectionIds: readonly string[]): Promise<Map<string, { customers: number; items: number }>> {
    const counts = new Map<string, { customers: number; items: number }>();
    for (const id of connectionIds) counts.set(id, { customers: 0, items: 0 });
    if (connectionIds.length === 0) return counts;
    const [customers, items] = await Promise.all([
        db.crmAccountingCustomerLink.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, connectionId: { in: [...connectionIds] }, state: 'EFFECTIVE' },
            _count: { _all: true },
        }),
        db.crmAccountingItemLink.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, connectionId: { in: [...connectionIds] }, state: 'EFFECTIVE' },
            _count: { _all: true },
        }),
    ]);
    for (const c of customers) counts.get(c.connectionId)!.customers = c._count._all;
    for (const i of items) counts.get(i.connectionId)!.items = i._count._all;
    return counts;
}

function toDetail(row: ConnectionRow, linkCounts: { customers: number; items: number }, now: Date): CrmAccountingConnectionDetail {
    const refusal = row.writesEnabled ? null : writesRefusal(row, now);
    return {
        ...toConnectionView(row, linkCounts),
        openQuestions: CRM_ACCOUNTING_OPEN_QUESTIONS[row.provider],
        can: {
            edit: true,
            check: row.disabledAt === null,
            enableWrites: { allowed: !row.writesEnabled && refusal === null, reason: row.writesEnabled ? null : refusal },
        },
    };
}

/** A connection of this workspace, or 404. */
export async function readConnection(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<ConnectionRow> {
    if (!isRecordId(connectionId)) throw notFound('Accounting connection not found.', { reason: 'CRM_ACCOUNTING_CONNECTION_NOT_FOUND' });
    const row = await db.crmAccountingConnection.findFirst({ where: { id: connectionId, tenantId: ctx.tenantId }, select: connectionSelect });
    if (!row) throw notFound('Accounting connection not found.', { reason: 'CRM_ACCOUNTING_CONNECTION_NOT_FOUND' });
    return row;
}

/** Refuse a connection that is no longer in use. */
export function assertConnectionInUse(row: ConnectionRow): void {
    if (row.disabledAt) {
        throw new ConflictError('This accounting connection is disabled.', { reason: 'CRM_ACCOUNTING_CONNECTION_DISABLED' });
    }
}

function labelField(value: unknown): { label: string; key: string } {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    if (label.length > CRM_ACCOUNTING_LABEL_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field: 'connectionLabel', max: CRM_ACCOUNTING_LABEL_MAX });
    }
    const key = nameKey(label);
    if (!key) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    return { label, key };
}

const LABEL_TAKEN = () =>
    new ConflictError('Another accounting connection has that name.', { reason: 'CRM_ACCOUNTING_LABEL_TAKEN', field: 'connectionLabel' });

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** The workspace's connections, in use first, then by name. */
export async function listCrmAccountingConnections(
    ctx: RequestContext,
    input: { includeDisabled?: boolean } = {},
): Promise<{ connections: CrmAccountingConnectionView[] }> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmAccountingConnection.findMany({
            where: { tenantId: ctx.tenantId, ...(input.includeDisabled ? {} : { disabledAt: null }) },
            orderBy: [{ connectionLabel: 'asc' }, { id: 'asc' }],
            take: CRM_ACCOUNTING_CONNECTIONS_MAX,
            select: connectionSelect,
        });
        const counts = await linkCountsFor(db, ctx, rows.map((r) => r.id));
        const views = rows.map((r) => toConnectionView(r, counts.get(r.id)!));
        views.sort((a, b) => Number(a.disabledAt !== null) - Number(b.disabledAt !== null));
        return { connections: views };
    });
}

/** One connection, with its checks, open questions and what the caller may do. */
export async function getCrmAccountingConnection(ctx: RequestContext, connectionId: string): Promise<CrmAccountingConnectionDetail> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readConnection(db, ctx, connectionId);
        const counts = await linkCountsFor(db, ctx, [row.id]);
        return toDetail(row, counts.get(row.id)!, new Date());
    });
}

export interface CreateCrmAccountingConnectionInput {
    provider: string;
    connectionLabel: string;
}

/** Finance connects a book: a provider and a label. It starts unchecked, with writes off. */
export async function createCrmAccountingConnection(
    ctx: RequestContext,
    input: CreateCrmAccountingConnectionInput,
): Promise<CrmAccountingConnectionDetail> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection');
    if (!(CRM_ACCOUNTING_PROVIDERS as readonly string[]).includes(input.provider)) {
        throw badRequest('That is not an accounting provider.', { reason: 'CRM_ACCOUNTING_PROVIDER_INVALID', field: 'provider' });
    }
    const provider = input.provider as CrmAccountingProvider;
    const { label, key } = labelField(input.connectionLabel);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const count = await db.crmAccountingConnection.count({ where: { tenantId: ctx.tenantId } });
            if (count >= CRM_ACCOUNTING_CONNECTIONS_MAX) {
                throw new ConflictError('This workspace keeps no more accounting connections.', {
                    reason: 'CRM_ACCOUNTING_CONNECTIONS_FULL',
                    max: CRM_ACCOUNTING_CONNECTIONS_MAX,
                });
            }
            if (await db.crmAccountingConnection.findFirst({ where: { tenantId: ctx.tenantId, connectionLabelKey: key }, select: { id: true } })) {
                throw LABEL_TAKEN();
            }
            const row = await db.crmAccountingConnection.create({
                data: {
                    tenantId: ctx.tenantId,
                    provider,
                    connectionLabel: label,
                    connectionLabelKey: key,
                    createdByUserId: ctx.userId as string,
                },
                select: connectionSelect,
            });
            await logEvent(db, ctx, {
                action: 'CRM_ACCOUNTING_CONNECTION_CREATED',
                entityType: 'CrmAccountingConnection',
                entityId: row.id,
                details: 'Accounting connection added',
                detailsJson: { category: 'custom', event: 'crm_accounting_connection_created', provider },
            });
            return toDetail(row, { customers: 0, items: 0 }, new Date());
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw LABEL_TAKEN();
        throw err;
    }
}

export interface UpdateCrmAccountingConnectionInput {
    expectedVersion: number;
    connectionLabel?: string;
    /** true stops using it (writes go off, links stay); false uses it again. */
    disabled?: boolean;
    /** true turns issuing on (only where `can.enableWrites` allows); false turns it off. */
    writesEnabled?: boolean;
}

/** Finance renames, disables, re-enables, or turns writes on or off, naming the version read. */
export async function updateCrmAccountingConnection(
    ctx: RequestContext,
    connectionId: string,
    input: UpdateCrmAccountingConnectionInput,
): Promise<CrmAccountingConnectionDetail> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    if (typeof input.expectedVersion !== 'number' || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    if (input.disabled === true && input.writesEnabled === true) {
        throw badRequest('A disabled connection issues nothing.', { reason: 'CRM_ACCOUNTING_CONNECTION_DISABLED', field: 'writesEnabled' });
    }
    const label = input.connectionLabel !== undefined ? labelField(input.connectionLabel) : null;
    try {
        return await runInTenantContext(ctx, async (db) => {
            const before = await readConnection(db, ctx, connectionId);
            if (before.version !== input.expectedVersion) throw staleVersion('CrmAccountingConnection', before.version);
            const now = new Date();
            const data: Prisma.CrmAccountingConnectionUpdateManyMutationInput = {};
            const changed: string[] = [];
            if (label && label.label !== before.connectionLabel) {
                if (
                    label.key !== nameKey(before.connectionLabel)
                    && (await db.crmAccountingConnection.findFirst({
                        where: { tenantId: ctx.tenantId, connectionLabelKey: label.key, id: { not: connectionId } },
                        select: { id: true },
                    }))
                ) {
                    throw LABEL_TAKEN();
                }
                data.connectionLabel = label.label;
                data.connectionLabelKey = label.key;
                changed.push('connectionLabel');
            }
            if (input.disabled === true && before.disabledAt === null) {
                data.disabledAt = now;
                data.disabledByUserId = ctx.userId as string;
                data.writesEnabled = false;
                changed.push('disabled');
            } else if (input.disabled === false && before.disabledAt !== null) {
                data.disabledAt = null;
                data.disabledByUserId = null;
                changed.push('disabled');
            }
            if (input.writesEnabled === true && !before.writesEnabled) {
                const refusal = writesRefusal({ ...before, disabledAt: input.disabled === false ? null : before.disabledAt }, now);
                if (refusal) {
                    throw new ConflictError('Writes cannot be turned on for this connection now.', { reason: refusal });
                }
                data.writesEnabled = true;
                changed.push('writesEnabled');
            } else if (input.writesEnabled === false && before.writesEnabled) {
                data.writesEnabled = false;
                changed.push('writesEnabled');
            }
            if (changed.length === 0) {
                const counts = await linkCountsFor(db, ctx, [before.id]);
                return toDetail(before, counts.get(before.id)!, now);
            }
            const moved = await db.crmAccountingConnection.updateMany({
                where: { id: connectionId, tenantId: ctx.tenantId, version: input.expectedVersion },
                data: { ...data, version: { increment: 1 } },
            });
            if (moved.count === 0) throw staleVersion('CrmAccountingConnection', before.version);
            const after = await readConnection(db, ctx, connectionId);
            await logEvent(db, ctx, {
                action: 'CRM_ACCOUNTING_CONNECTION_UPDATED',
                entityType: 'CrmAccountingConnection',
                entityId: connectionId,
                details: 'Accounting connection changed',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_accounting_connection_updated',
                    changedFields: changed,
                    writesEnabled: after.writesEnabled,
                    disabled: after.disabledAt !== null,
                },
            });
            const counts = await linkCountsFor(db, ctx, [after.id]);
            return toDetail(after, counts.get(after.id)!, now);
        });
    } catch (err) {
        if (isUniqueViolation(err)) throw LABEL_TAKEN();
        throw err;
    }
}

/**
 * Finance checks what the book answers, and the result is recorded. The book
 * is read outside any transaction; the result is written against the version
 * read. A check that does not pass turns writes off in the same write.
 */
export async function checkCrmAccountingConnection(
    ctx: RequestContext,
    connectionId: string,
    input: { expectedVersion: number },
): Promise<CrmAccountingConnectionDetail> {
    await assertCrmFinanceReviewer(ctx, 'CrmAccountingConnection', connectionId);
    if (typeof input.expectedVersion !== 'number' || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    const before = await runInTenantContext(ctx, (db) => readConnection(db, ctx, connectionId));
    if (before.version !== input.expectedVersion) throw staleVersion('CrmAccountingConnection', before.version);
    assertConnectionInUse(before);
    const run = await runCapabilityCheck(accountingAdapterFor(before), before.provider);
    return runInTenantContext(ctx, async (db) => {
        const now = new Date();
        const keepWrites = before.writesEnabled && run.outcome === 'PASSED';
        const moved = await db.crmAccountingConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, version: input.expectedVersion, disabledAt: null },
            data: {
                capabilityCheckedAt: now,
                capabilityCheckedByUserId: ctx.userId as string,
                capabilityOutcome: run.outcome,
                capabilityResultsJson: run.results as unknown as Prisma.InputJsonValue,
                writesEnabled: keepWrites,
                version: { increment: 1 },
            },
        });
        if (moved.count === 0) {
            const latest = await readConnection(db, ctx, connectionId);
            assertConnectionInUse(latest);
            throw staleVersion('CrmAccountingConnection', latest.version);
        }
        const after = await readConnection(db, ctx, connectionId);
        await logEvent(db, ctx, {
            action: 'CRM_ACCOUNTING_CONNECTION_CHECKED',
            entityType: 'CrmAccountingConnection',
            entityId: connectionId,
            details: 'Accounting connection checked',
            detailsJson: {
                category: 'custom',
                event: 'crm_accounting_connection_checked',
                provider: after.provider,
                outcome: run.outcome,
                writesEnabled: after.writesEnabled,
                writesTurnedOff: before.writesEnabled && !after.writesEnabled,
            },
        });
        const counts = await linkCountsFor(db, ctx, [after.id]);
        return toDetail(after, counts.get(after.id)!, now);
    });
}
