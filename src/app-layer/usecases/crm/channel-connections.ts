/**
 * CRM's mailbox and calendar connections (Inflect Business P08.1): the team
 * mailboxes and calendars a manager connects CRM to, each a GRANT the
 * provider gave this workspace, registered separately by kind.
 *
 * A connection starts at the least access its kind has (a mailbox's message
 * metadata, a calendar's free and busy times). Reading message content,
 * sending replies (which needs content) and writing calendar events are each
 * a further opt-in: turning one on asks the provider for a grant that holds
 * it, and is refused when the provider grants less. Turning one off applies
 * here at once, and also asks the provider for the narrower grant; when the
 * provider cannot give it, CRM still uses nothing beyond what is turned on,
 * and the result says the provider still holds the wider grant.
 *
 * The provider's token is encrypted (Epic B) and never shown. Revoking is
 * final: the token is cleared here first, then released at the provider, and
 * a provider that cannot be reached is reported, never retried silently.
 * Reconnecting the same address is a new connection.
 *
 * Shared conversations are seen only by the members a connection names
 * (`assigneeUserIds`), each an ACTIVE member who can read CRM when named.
 *
 * Everything here is a manager's: a person holding `crm.team_manage`, never a
 * key. Every change names the version read (409 `CRM_STALE_VERSION`).
 *
 * Only the SYNTHETIC provider is built (`src/lib/crm/channels/`). A real
 * mailbox or calendar provider is a new sub-processor with its own notice
 * window, and is added in `channelAdapterFor` only after it.
 */
import type { CrmChannelKind, CrmChannelProvider, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { hashForLookup } from '@/lib/security/encryption';
import { permissionsForMembership } from '@/lib/permissions';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { emailForLookup, nameKey } from '@/lib/crm/normalize';
import {
    CRM_CHANNEL_KINDS,
    CRM_CHANNEL_PROVIDERS,
    holdsScopes,
    scopesFor,
    type ChannelFailure,
    type CrmChannelScope,
} from '@/lib/crm/channels/contract';
import { channelAdapterFor } from '@/lib/crm/channels/resolve';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertCrmChannelManager, isRecordId } from './policy';
import { staleVersion } from './records';

export const CRM_CHANNEL_LABEL_MAX = 80;
export const CRM_CHANNEL_ADDRESS_MAX = 254;
/** The most live connections one workspace keeps. */
export const CRM_CHANNEL_CONNECTIONS_MAX = 20;
/** The most members one connection names. */
export const CRM_CHANNEL_ASSIGNEES_MAX = 50;

export const CRM_CHANNEL_SYNC_OUTCOMES = ['OK', 'FAILED', 'REVOKED'] as const;
export type CrmChannelSyncOutcome = (typeof CRM_CHANNEL_SYNC_OUTCOMES)[number];

export const channelConnectionSelect = {
    id: true,
    kind: true,
    provider: true,
    connectionLabel: true,
    channelAddress: true,
    grantedAt: true,
    contentEnabledAt: true,
    contentEnabledByUserId: true,
    replyEnabledAt: true,
    replyEnabledByUserId: true,
    writeEnabledAt: true,
    writeEnabledByUserId: true,
    assigneeUserIds: true,
    lastSyncAt: true,
    lastSyncOutcome: true,
    lastSyncCode: true,
    syncFailureCount: true,
    syncPausedAt: true,
    syncPausedByUserId: true,
    lastCheckedAt: true,
    lastCheckedByUserId: true,
    lastCheckOutcome: true,
    lastCheckCode: true,
    revokedAt: true,
    revokedByUserId: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} as const;

export type ChannelConnectionRow = Prisma.CrmChannelConnectionGetPayload<{ select: typeof channelConnectionSelect }>;

interface Stamp {
    at: Date;
    byUserId: string;
}

export interface CrmChannelConnectionView {
    id: string;
    kind: CrmChannelKind;
    provider: CrmChannelProvider;
    connectionLabel: string;
    /** The mailbox or calendar address at the provider. */
    channelAddress: string;
    /** What CRM may use now, from the opt-ins. */
    scopes: CrmChannelScope[];
    grantedAt: Date;
    content: Stamp | null;
    reply: Stamp | null;
    write: Stamp | null;
    assigneeUserIds: string[];
    lastSync: { at: Date; outcome: CrmChannelSyncOutcome; code: string | null } | null;
    syncFailureCount: number;
    syncPaused: Stamp | null;
    lastCheck: { at: Date; byUserId: string; outcome: CrmChannelSyncOutcome; code: string | null } | null;
    revoked: Stamp | null;
    version: number;
    createdByUserId: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface CrmChannelConnectionDetail extends CrmChannelConnectionView {
    /** The opt-ins this kind offers. */
    optIns: { content: boolean; reply: boolean; write: boolean };
    can: { edit: boolean; check: boolean; revoke: boolean };
}

function stamp(at: Date | null, byUserId: string | null): Stamp | null {
    return at && byUserId ? { at, byUserId } : null;
}

function readOutcome(value: string | null): CrmChannelSyncOutcome | null {
    return value && (CRM_CHANNEL_SYNC_OUTCOMES as readonly string[]).includes(value) ? (value as CrmChannelSyncOutcome) : null;
}

function optInsOf(row: Pick<ChannelConnectionRow, 'contentEnabledAt' | 'replyEnabledAt' | 'writeEnabledAt'>) {
    return { content: row.contentEnabledAt !== null, reply: row.replyEnabledAt !== null, write: row.writeEnabledAt !== null };
}

export function toChannelConnectionView(row: ChannelConnectionRow): CrmChannelConnectionView {
    const syncOutcome = readOutcome(row.lastSyncOutcome);
    const checkOutcome = readOutcome(row.lastCheckOutcome);
    return {
        id: row.id,
        kind: row.kind,
        provider: row.provider,
        connectionLabel: row.connectionLabel,
        channelAddress: row.channelAddress,
        scopes: row.revokedAt ? [] : scopesFor(row.kind, optInsOf(row)),
        grantedAt: row.grantedAt,
        content: stamp(row.contentEnabledAt, row.contentEnabledByUserId),
        reply: stamp(row.replyEnabledAt, row.replyEnabledByUserId),
        write: stamp(row.writeEnabledAt, row.writeEnabledByUserId),
        assigneeUserIds: row.assigneeUserIds,
        lastSync: row.lastSyncAt && syncOutcome ? { at: row.lastSyncAt, outcome: syncOutcome, code: row.lastSyncCode } : null,
        syncFailureCount: row.syncFailureCount,
        syncPaused: stamp(row.syncPausedAt, row.syncPausedByUserId),
        lastCheck:
            row.lastCheckedAt && row.lastCheckedByUserId && checkOutcome
                ? { at: row.lastCheckedAt, byUserId: row.lastCheckedByUserId, outcome: checkOutcome, code: row.lastCheckCode }
                : null,
        revoked: stamp(row.revokedAt, row.revokedByUserId),
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

function toDetail(row: ChannelConnectionRow): CrmChannelConnectionDetail {
    const live = row.revokedAt === null;
    return {
        ...toChannelConnectionView(row),
        optIns: { content: row.kind === 'MAILBOX', reply: row.kind === 'MAILBOX', write: row.kind === 'CALENDAR' },
        can: { edit: live, check: live, revoke: live },
    };
}

const NOT_FOUND = () => notFound('Connection not found.', { reason: 'CRM_CHANNEL_CONNECTION_NOT_FOUND' });

/** A connection of this workspace, or 404. */
export async function readChannelConnection(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<ChannelConnectionRow> {
    if (!isRecordId(connectionId)) throw NOT_FOUND();
    const row = await db.crmChannelConnection.findFirst({
        where: { id: connectionId, tenantId: ctx.tenantId },
        select: channelConnectionSelect,
    });
    if (!row) throw NOT_FOUND();
    return row;
}

/** The connection with its token, for a call to the provider. */
async function readWithToken(db: PrismaTx, ctx: RequestContext, connectionId: string) {
    if (!isRecordId(connectionId)) throw NOT_FOUND();
    const row = await db.crmChannelConnection.findFirst({
        where: { id: connectionId, tenantId: ctx.tenantId },
        select: { ...channelConnectionSelect, grantToken: true },
    });
    if (!row) throw NOT_FOUND();
    return row;
}

const REVOKED = () => new ConflictError('This connection was revoked.', { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' });

function assertLive(row: { revokedAt: Date | null }): void {
    if (row.revokedAt) throw REVOKED();
}

function assertVersion(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    return value;
}

function labelField(value: unknown): { label: string; key: string } {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    if (label.length > CRM_CHANNEL_LABEL_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field: 'connectionLabel', max: CRM_CHANNEL_LABEL_MAX });
    }
    const key = nameKey(label);
    if (!key) throw badRequest('Name the connection.', { reason: 'CRM_FIELD_REQUIRED', field: 'connectionLabel' });
    return { label, key: key.slice(0, CRM_CHANNEL_LABEL_MAX) };
}

/** A mailbox or calendar address, as matched: trimmed and lower-cased. */
export function channelAddressField(value: unknown): string {
    const address = typeof value === 'string' ? emailForLookup(value) : null;
    if (!address || address.length > CRM_CHANNEL_ADDRESS_MAX) {
        throw badRequest('Enter the mailbox or calendar address.', { reason: 'CRM_CHANNEL_ADDRESS_INVALID', field: 'channelAddress' });
    }
    return address;
}

/** The keyed hash an address is matched by, in CRM's own domain. */
export function channelAddressHash(address: string): string {
    return hashForLookup(`crm:channel:${address}`);
}

const LABEL_TAKEN = () =>
    new ConflictError('Another connection has that name.', { reason: 'CRM_CHANNEL_LABEL_TAKEN', field: 'connectionLabel' });

const ALREADY_CONNECTED = () =>
    new ConflictError('That address is already connected.', { reason: 'CRM_CHANNEL_ALREADY_CONNECTED', field: 'channelAddress' });

function grantFailed(failure: ChannelFailure): ConflictError {
    return new ConflictError('The provider did not grant that access.', { reason: 'CRM_CHANNEL_GRANT_FAILED', failure });
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

async function labelTaken(db: PrismaTx, ctx: RequestContext, key: string, exceptId?: string): Promise<boolean> {
    const other = await db.crmChannelConnection.findFirst({
        where: { tenantId: ctx.tenantId, connectionLabelKey: key, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
        select: { id: true },
    });
    return other !== null;
}

/**
 * The members named for a connection: each ACTIVE here and able to read CRM
 * now, at most `CRM_CHANNEL_ASSIGNEES_MAX`, in the order given, once each.
 * Whoever is not `named` yet needs a seat too.
 */
async function assigneesField(db: PrismaTx, ctx: RequestContext, value: unknown, named: readonly string[]): Promise<string[]> {
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && isRecordId(v))) {
        throw badRequest('Name the members by their ids.', { reason: 'CRM_CHANNEL_ASSIGNEES_INVALID', field: 'assigneeUserIds' });
    }
    const ids = [...new Set(value as string[])];
    if (ids.length > CRM_CHANNEL_ASSIGNEES_MAX) {
        throw badRequest('A connection names at most 50 members.', {
            reason: 'CRM_CHANNEL_ASSIGNEES_TOO_MANY',
            field: 'assigneeUserIds',
            max: CRM_CHANNEL_ASSIGNEES_MAX,
        });
    }
    if (ids.length === 0) return [];
    const rows = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: ids }, status: 'ACTIVE' },
        select: {
            userId: true,
            role: true,
            restrictedAccess: true,
            customRole: { select: { permissionsJson: true, baseRole: true } },
        },
        take: ids.length,
    });
    const able = new Set(rows.filter((m) => permissionsForMembership(m).crm.view).map((m) => m.userId));
    const refuse = (userIds: string[]) =>
        badRequest('Each member named must be active here and able to read CRM.', {
            reason: 'CRM_CHANNEL_ASSIGNEE_NOT_ELIGIBLE',
            field: 'assigneeUserIds',
            userIds,
        });
    const refused = ids.filter((id) => !able.has(id));
    if (refused.length > 0) throw refuse(refused);
    const added = ids.filter((id) => !named.includes(id));
    await assertSeatsInTx(db, ctx, 'CRM', added, refuse(added));
    return ids;
}

/** Release a grant at the provider, reporting whether it was released. Never throws. */
async function releaseGrant(provider: CrmChannelProvider, token: string): Promise<{ released: boolean; failure: ChannelFailure | null }> {
    try {
        const res = await channelAdapterFor({ provider }).revoke(token);
        if (res.ok || res.failure === 'GRANT_REVOKED') return { released: true, failure: null };
        return { released: false, failure: res.failure };
    } catch {
        return { released: false, failure: 'UNEXPECTED_SHAPE' };
    }
}

/**
 * Remove the message bodies CRM kept from a mailbox (P08.2): when its content
 * opt-in is turned off and when it is revoked. Each message keeps its
 * metadata and is stamped with when its body went; the provider's mail is
 * not touched. The text of the replies written on it goes too, so a reply
 * still waiting is refused when the send job asks again.
 */
async function removeMailBodiesInTx(db: PrismaTx, ctx: RequestContext, connectionId: string, at: Date): Promise<number> {
    const removed = await db.crmMailMessage.updateMany({
        where: { tenantId: ctx.tenantId, connectionId, bodyRemovedAt: null, messageBody: { not: null } },
        data: { messageBody: null, bodyRemovedAt: at },
    });
    const replies = await db.crmMailReply.updateMany({
        where: { tenantId: ctx.tenantId, connectionId, bodyRemovedAt: null, replyBody: { not: null } },
        data: { replyBody: null, bodyRemovedAt: at },
    });
    return removed.count + replies.count;
}

/** The workspace's connections, live first, then by kind and name. */
export async function listCrmChannelConnections(
    ctx: RequestContext,
    input: { kind?: string; includeRevoked?: boolean } = {},
): Promise<{ connections: CrmChannelConnectionView[]; truncated: boolean }> {
    await assertCrmChannelManager(ctx);
    if (input.kind !== undefined && !(CRM_CHANNEL_KINDS as readonly string[]).includes(input.kind)) {
        throw badRequest('That is not a kind of connection.', { reason: 'CRM_CHANNEL_KIND_INVALID', field: 'kind' });
    }
    const take = input.includeRevoked ? 200 : CRM_CHANNEL_CONNECTIONS_MAX;
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmChannelConnection.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(input.kind ? { kind: input.kind as CrmChannelKind } : {}),
                ...(input.includeRevoked ? {} : { revokedAt: null }),
            },
            orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { kind: 'asc' }, { connectionLabelKey: 'asc' }, { id: 'asc' }],
            take: take + 1,
            select: channelConnectionSelect,
        });
        return { connections: rows.slice(0, take).map(toChannelConnectionView), truncated: rows.length > take };
    });
}

/** One connection, with what the caller may do. */
export async function getCrmChannelConnection(ctx: RequestContext, connectionId: string): Promise<CrmChannelConnectionDetail> {
    await assertCrmChannelManager(ctx, connectionId);
    return runInTenantContext(ctx, async (db) => toDetail(await readChannelConnection(db, ctx, connectionId)));
}

export interface CreateCrmChannelConnectionInput {
    kind: string;
    provider: string;
    connectionLabel: string;
    channelAddress: string;
}

/**
 * A manager connects a team mailbox or a calendar. The provider is asked for
 * the kind's least access only, outside any transaction; nothing is written
 * when it does not grant it. A grant made for a connection that could not be
 * recorded is released again.
 */
export async function createCrmChannelConnection(
    ctx: RequestContext,
    input: CreateCrmChannelConnectionInput,
): Promise<CrmChannelConnectionDetail> {
    await assertCrmChannelManager(ctx);
    if (!(CRM_CHANNEL_KINDS as readonly string[]).includes(input.kind)) {
        throw badRequest('That is not a kind of connection.', { reason: 'CRM_CHANNEL_KIND_INVALID', field: 'kind' });
    }
    if (!(CRM_CHANNEL_PROVIDERS as readonly string[]).includes(input.provider)) {
        throw badRequest('That is not a mailbox or calendar provider.', { reason: 'CRM_CHANNEL_PROVIDER_INVALID', field: 'provider' });
    }
    const kind = input.kind as CrmChannelKind;
    const provider = input.provider as CrmChannelProvider;
    const { label, key } = labelField(input.connectionLabel);
    const address = channelAddressField(input.channelAddress);
    const hash = channelAddressHash(address);

    const precheck = async (db: PrismaTx): Promise<void> => {
        const live = await db.crmChannelConnection.count({ where: { tenantId: ctx.tenantId, revokedAt: null } });
        if (live >= CRM_CHANNEL_CONNECTIONS_MAX) {
            throw new ConflictError('This workspace keeps no more connections.', {
                reason: 'CRM_CHANNEL_CONNECTIONS_FULL',
                max: CRM_CHANNEL_CONNECTIONS_MAX,
            });
        }
        const same = await db.crmChannelConnection.findFirst({
            where: { tenantId: ctx.tenantId, kind, channelAddressHash: hash, revokedAt: null },
            select: { id: true },
        });
        if (same) throw ALREADY_CONNECTED();
        if (await labelTaken(db, ctx, key)) throw LABEL_TAKEN();
    };
    await runInTenantContext(ctx, precheck);

    const wanted = scopesFor(kind, { content: false, reply: false, write: false });
    const grant = await channelAdapterFor({ provider }).authorize({ kind, address, scopes: wanted });
    if (!grant.ok) throw grantFailed(grant.failure);
    if (!holdsScopes(grant.value.scopes, wanted)) {
        await releaseGrant(provider, grant.value.token);
        throw grantFailed('REFUSED');
    }

    try {
        return await runInTenantContext(ctx, async (db) => {
            await precheck(db);
            const row = await db.crmChannelConnection.create({
                data: {
                    tenantId: ctx.tenantId,
                    kind,
                    provider,
                    connectionLabel: label,
                    connectionLabelKey: key,
                    channelAddress: address,
                    channelAddressHash: hash,
                    grantToken: grant.value.token,
                    createdByUserId: ctx.userId as string,
                },
                select: channelConnectionSelect,
            });
            await logEvent(db, ctx, {
                action: 'CRM_CHANNEL_CONNECTION_CREATED',
                entityType: 'CrmChannelConnection',
                entityId: row.id,
                details: 'Mailbox or calendar connected',
                detailsJson: { category: 'custom', event: 'crm_channel_connection_created', kind, provider, scopes: wanted },
            });
            return toDetail(row);
        });
    } catch (err) {
        await releaseGrant(provider, grant.value.token);
        if (isUniqueViolation(err)) throw ALREADY_CONNECTED();
        throw err;
    }
}

export interface UpdateCrmChannelConnectionInput {
    expectedVersion: number;
    connectionLabel?: string;
    /** A mailbox's message content. */
    content?: boolean;
    /** A mailbox's replies; needs content. */
    reply?: boolean;
    /** A calendar's event writes. */
    write?: boolean;
    assigneeUserIds?: string[];
    /** true pauses synchronisation (the recovery switch); false resumes it. */
    syncPaused?: boolean;
}

export interface CrmChannelConnectionChange {
    connection: CrmChannelConnectionDetail;
    /**
     * After an opt-in was turned off: whether the provider also narrowed the
     * grant. False means the provider still holds the wider grant, though CRM
     * uses only what is turned on. Null when no access changed.
     */
    providerNarrowed: boolean | null;
}

/**
 * A manager renames a connection, turns an opt-in on or off, names its
 * members, or pauses or resumes synchronisation, naming the version read.
 */
export async function updateCrmChannelConnection(
    ctx: RequestContext,
    connectionId: string,
    input: UpdateCrmChannelConnectionInput,
): Promise<CrmChannelConnectionChange> {
    await assertCrmChannelManager(ctx, connectionId);
    const expectedVersion = assertVersion(input.expectedVersion);
    for (const field of ['content', 'reply', 'write', 'syncPaused'] as const) {
        if (input[field] !== undefined && typeof input[field] !== 'boolean') {
            throw badRequest('Answer yes or no.', { reason: 'CRM_FIELD_INVALID', field });
        }
    }
    const label = input.connectionLabel !== undefined ? labelField(input.connectionLabel) : null;

    const before = await runInTenantContext(ctx, (db) => readWithToken(db, ctx, connectionId));
    assertLive(before);
    if (before.version !== expectedVersion) throw staleVersion('CrmChannelConnection', before.version);

    const current = optInsOf(before);
    const next = {
        content: input.content ?? current.content,
        reply: input.reply ?? current.reply,
        write: input.write ?? current.write,
    };
    // Turning content off turns replies off with it: a reply quotes what it answers.
    if (input.content === false && input.reply === undefined) next.reply = false;
    if (before.kind === 'MAILBOX' && next.write) {
        throw badRequest('A mailbox writes no calendar events.', { reason: 'CRM_CHANNEL_OPT_IN_NOT_OFFERED', field: 'write' });
    }
    if (before.kind === 'CALENDAR' && (next.content || next.reply)) {
        throw badRequest('A calendar has no messages.', {
            reason: 'CRM_CHANNEL_OPT_IN_NOT_OFFERED',
            field: input.reply ? 'reply' : 'content',
        });
    }
    if (next.reply && !next.content) {
        throw badRequest('Replies need message content turned on.', { reason: 'CRM_CHANNEL_REPLY_NEEDS_CONTENT', field: 'reply' });
    }

    const heldScopes = scopesFor(before.kind, current);
    const wantedScopes = scopesFor(before.kind, next);
    const accessChanged = heldScopes.length !== wantedScopes.length || !holdsScopes(heldScopes, wantedScopes);
    const widening = !holdsScopes(heldScopes, wantedScopes);
    const adapter = channelAdapterFor({ provider: before.provider });

    // Ask the provider for the new grant before anything is written.
    let newToken: string | null = null;
    let providerNarrowed: boolean | null = null;
    if (accessChanged) {
        const grant = await adapter.authorize({ kind: before.kind, address: before.channelAddress, scopes: wantedScopes });
        if (grant.ok && holdsScopes(grant.value.scopes, wantedScopes)) {
            newToken = grant.value.token;
        } else {
            if (grant.ok) await releaseGrant(before.provider, grant.value.token);
            if (widening) throw grantFailed(grant.ok ? 'REFUSED' : grant.failure);
        }
        providerNarrowed = widening ? null : newToken !== null;
    }

    let result: CrmChannelConnectionChange;
    try {
        result = await runInTenantContext(ctx, async (db) => {
            const now = new Date();
            const data: Prisma.CrmChannelConnectionUpdateManyMutationInput = {};
            const changed: string[] = [];
            if (label && label.label !== before.connectionLabel) {
                if (label.key !== nameKey(before.connectionLabel) && (await labelTaken(db, ctx, label.key, connectionId))) throw LABEL_TAKEN();
                data.connectionLabel = label.label;
                data.connectionLabelKey = label.key;
                changed.push('connectionLabel');
            }
            const optIn = (field: 'content' | 'reply' | 'write', atKey: 'contentEnabledAt' | 'replyEnabledAt' | 'writeEnabledAt', byKey: 'contentEnabledByUserId' | 'replyEnabledByUserId' | 'writeEnabledByUserId') => {
                if (next[field] === current[field]) return;
                data[atKey] = next[field] ? now : null;
                data[byKey] = next[field] ? (ctx.userId as string) : null;
                changed.push(field);
            };
            optIn('content', 'contentEnabledAt', 'contentEnabledByUserId');
            optIn('reply', 'replyEnabledAt', 'replyEnabledByUserId');
            optIn('write', 'writeEnabledAt', 'writeEnabledByUserId');
            if (newToken) {
                data.grantToken = newToken;
                data.grantedAt = now;
            }
            let unnamed: string[] = [];
            if (input.assigneeUserIds !== undefined) {
                const assignees = await assigneesField(db, ctx, input.assigneeUserIds, before.assigneeUserIds);
                if (assignees.join('\u0000') !== before.assigneeUserIds.join('\u0000')) {
                    data.assigneeUserIds = assignees;
                    changed.push('assigneeUserIds');
                    unnamed = before.assigneeUserIds.filter((id) => !assignees.includes(id));
                }
            }
            if (input.syncPaused === true && before.syncPausedAt === null) {
                data.syncPausedAt = now;
                data.syncPausedByUserId = ctx.userId as string;
                changed.push('syncPaused');
            } else if (input.syncPaused === false && before.syncPausedAt !== null) {
                data.syncPausedAt = null;
                data.syncPausedByUserId = null;
                changed.push('syncPaused');
            }
            if (changed.length === 0) return { connection: toDetail(await readChannelConnection(db, ctx, connectionId)), providerNarrowed: null };
            const moved = await db.crmChannelConnection.updateMany({
                where: { id: connectionId, tenantId: ctx.tenantId, version: expectedVersion, revokedAt: null },
                data: { ...data, version: { increment: 1 } },
            });
            if (moved.count === 0) {
                const latest = await readChannelConnection(db, ctx, connectionId);
                assertLive(latest);
                throw staleVersion('CrmChannelConnection', latest.version);
            }
            // A member no longer named stops seeing the mailbox's conversations at
            // once (`visibleMailThreadWhere`); those assigned to them go back to
            // the inbox unassigned.
            const unassigned = unnamed.length === 0
                ? 0
                : (
                      await db.crmMailThread.updateMany({
                          where: { tenantId: ctx.tenantId, connectionId, assigneeUserId: { in: unnamed } },
                          data: { assigneeUserId: null, version: { increment: 1 } },
                      })
                  ).count;
            // Content turned off: the bodies CRM kept go with it.
            const bodiesRemoved = current.content && !next.content ? await removeMailBodiesInTx(db, ctx, connectionId, now) : 0;
            const after = await readChannelConnection(db, ctx, connectionId);
            await logEvent(db, ctx, {
                action: 'CRM_CHANNEL_CONNECTION_UPDATED',
                entityType: 'CrmChannelConnection',
                entityId: connectionId,
                details: 'Mailbox or calendar connection changed',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_channel_connection_updated',
                    changedFields: changed,
                    scopes: accessChanged ? wantedScopes : heldScopes,
                    providerNarrowed,
                    assigneeCount: after.assigneeUserIds.length,
                    syncPaused: after.syncPausedAt !== null,
                    conversationsUnassigned: unassigned,
                    bodiesRemoved,
                },
            });
            return { connection: toDetail(after), providerNarrowed };
        });
    } catch (err) {
        // The new grant was never recorded: release it, keep the one on file.
        if (newToken) await releaseGrant(before.provider, newToken);
        if (isUniqueViolation(err)) throw LABEL_TAKEN();
        throw err;
    }
    // The old grant was replaced: release it.
    if (newToken && before.grantToken) await releaseGrant(before.provider, before.grantToken);
    return result;
}

export interface CrmChannelConnectionRevocation {
    connection: CrmChannelConnectionDetail;
    /** Whether the provider released the grant; false when it could not be reached. Null when it was already revoked. */
    providerRevoked: boolean | null;
}

/**
 * A manager revokes a connection. It is revoked here FIRST (the token cleared
 * in the same write, the mail bodies and calendar busy times CRM kept removed
 * in the same transaction), so nothing reads through it from that moment, then
 * the grant is released at the provider. A provider that cannot be reached is
 * reported and recorded. Revoking a revoked connection answers it as it is.
 */
export async function revokeCrmChannelConnection(
    ctx: RequestContext,
    connectionId: string,
    input: { expectedVersion: number },
): Promise<CrmChannelConnectionRevocation> {
    await assertCrmChannelManager(ctx, connectionId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const revoked = await runInTenantContext(ctx, async (db) => {
        const before = await readWithToken(db, ctx, connectionId);
        if (before.revokedAt) return { row: before as ChannelConnectionRow, token: null, provider: before.provider };
        if (before.version !== expectedVersion) throw staleVersion('CrmChannelConnection', before.version);
        const at = new Date();
        const moved = await db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, version: expectedVersion, revokedAt: null },
            data: {
                grantToken: null,
                revokedAt: at,
                revokedByUserId: ctx.userId as string,
                version: { increment: 1 },
            },
        });
        if (moved.count === 0) {
            const latest = await readChannelConnection(db, ctx, connectionId);
            if (latest.revokedAt) return { row: latest, token: null, provider: latest.provider };
            throw staleVersion('CrmChannelConnection', latest.version);
        }
        // The bodies CRM kept go with the grant; the conversations, their
        // metadata and their links to CRM records stay. A calendar's busy
        // times go whole: nothing else in CRM points at them (P08.3).
        const bodiesRemoved = await removeMailBodiesInTx(db, ctx, connectionId, at);
        const eventsRemoved = (await db.crmCalendarEvent.deleteMany({ where: { tenantId: ctx.tenantId, connectionId } })).count;
        const after = await readChannelConnection(db, ctx, connectionId);
        await logEvent(db, ctx, {
            action: 'CRM_CHANNEL_CONNECTION_REVOKED',
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            details: 'Mailbox or calendar connection revoked',
            detailsJson: {
                category: 'custom',
                event: 'crm_channel_connection_revoked',
                kind: after.kind,
                provider: after.provider,
                bodiesRemoved,
                eventsRemoved,
            },
        });
        return { row: after, token: before.grantToken, provider: before.provider };
    });
    if (!revoked.token) return { connection: toDetail(revoked.row), providerRevoked: null };
    const release = await releaseGrant(revoked.provider, revoked.token);
    if (!release.released) {
        await runInTenantContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'CRM_CHANNEL_GRANT_RELEASE_FAILED',
                entityType: 'CrmChannelConnection',
                entityId: connectionId,
                details: 'The provider did not confirm the revoked grant was released',
                detailsJson: { category: 'custom', event: 'crm_channel_grant_release_failed', failure: release.failure },
            }),
        );
    }
    return { connection: toDetail(revoked.row), providerRevoked: release.released };
}

/**
 * A manager asks the provider what the grant still allows, and the answer is
 * recorded as the connection's last check: OK when it holds every scope the
 * connection uses, FAILED (`CRM_CHANNEL_GRANT_NARROWER`, or the provider's
 * failure) otherwise, REVOKED when the provider no longer knows the grant.
 * A check result moves no version.
 */
export async function checkCrmChannelConnection(ctx: RequestContext, connectionId: string): Promise<CrmChannelConnectionDetail> {
    await assertCrmChannelManager(ctx, connectionId);
    const before = await runInTenantContext(ctx, (db) => readWithToken(db, ctx, connectionId));
    assertLive(before);
    const wanted = scopesFor(before.kind, optInsOf(before));
    let outcome: CrmChannelSyncOutcome;
    let code: string | null;
    try {
        const probe = await channelAdapterFor({ provider: before.provider }).probe(before.grantToken as string);
        if (probe.ok) {
            const holds = holdsScopes(probe.value.scopes, wanted);
            outcome = holds ? 'OK' : 'FAILED';
            code = holds ? null : 'CRM_CHANNEL_GRANT_NARROWER';
        } else if (probe.failure === 'GRANT_REVOKED') {
            outcome = 'REVOKED';
            code = 'GRANT_REVOKED';
        } else {
            outcome = 'FAILED';
            code = probe.failure;
        }
    } catch {
        outcome = 'FAILED';
        code = 'UNEXPECTED_SHAPE';
    }
    return runInTenantContext(ctx, async (db) => {
        const moved = await db.crmChannelConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId, revokedAt: null },
            data: { lastCheckedAt: new Date(), lastCheckedByUserId: ctx.userId as string, lastCheckOutcome: outcome, lastCheckCode: code },
        });
        if (moved.count === 0) throw REVOKED();
        const after = await readChannelConnection(db, ctx, connectionId);
        await logEvent(db, ctx, {
            action: 'CRM_CHANNEL_CONNECTION_CHECKED',
            entityType: 'CrmChannelConnection',
            entityId: connectionId,
            details: 'Mailbox or calendar connection checked',
            detailsJson: { category: 'custom', event: 'crm_channel_connection_checked', outcome, code },
        });
        return toDetail(after);
    });
}
