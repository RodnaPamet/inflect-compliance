/**
 * Slack's rows in the PM module (Islestone modules A38b and A38e; Islestone's
 * `ChatRepository.ts`, sub-phases 5.4a and 5.4b, same licensor): a workspace's
 * connections, its members' links and the channels its rules post to. Every query is filtered by `tenantId` and
 * runs in the caller's module transaction, but three, which run under a named
 * bypass before any workspace is known: a connection by its Slack team (the
 * receiver), the same with whose Slack user acts (A38c), and the workspaces a
 * person linked in (a sign-out). The bot token is read by `connectedTokenOf` and
 * `teardownTokenOf` alone.
 */
import type { ChatChannelRemovalReason, ChatConnectionState, ChatConnectionStopReason, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** At most this many Slack connections a workspace (Islestone's decision 785). */
export const CHAT_CONNECTION_LIMIT = 5;
/** At most this many Slack channels a workspace (Islestone's decision 790). */
export const CHAT_CHANNEL_LIMIT = 50;
/** A page of a connection's linked accounts. */
export const CHAT_IDENTITY_PAGE = 50;
/** The workspaces one sign-out ends a person's links in, at most. */
const LINKED_WORKSPACES_MAX = 200;

const connectionSelect = {
    id: true,
    provider: true,
    providerWorkspaceId: true,
    workspaceNameEncrypted: true,
    state: true,
    stopReason: true,
    lastReceivedAt: true,
    version: true,
    connectedAt: true,
} satisfies Prisma.ChatConnectionSelect;

export type ChatConnectionRow = Prisma.ChatConnectionGetPayload<{ select: typeof connectionSelect }>;

const channelSelect = {
    id: true,
    connectionId: true,
    providerChannelId: true,
    channelNameEncrypted: true,
    sharedOutside: true,
    status: true,
    removalReason: true,
    addedByUserId: true,
    createdAt: true,
    connection: { select: { state: true } },
} satisfies Prisma.ChatChannelSelect;

export type ChatChannelRow = Prisma.ChatChannelGetPayload<{ select: typeof channelSelect }>;

/** What an install stores: the encrypted columns' plaintext, which the client encrypts. */
export interface ChatInstallData {
    workspaceNameEncrypted: string;
    tokenEncrypted: string;
    grantedScopes: string[];
    connectedByUserId: string;
}

export class ChatRepository {
    // ─── Connections ─────────────────────────────────────────────────

    /** One workspace's installs take turns: the limit is counted after the insert. */
    static async lockWorkspaceInstalls(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-chat-connections:${ctx.tenantId}`}))`;
    }

    /** The workspace's connections, newest first. */
    static async connections(db: PrismaTx, ctx: Ctx): Promise<ChatConnectionRow[]> {
        return db.chatConnection.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: CHAT_CONNECTION_LIMIT * 2, select: connectionSelect });
    }

    static async connection(db: PrismaTx, ctx: Ctx, id: string): Promise<ChatConnectionRow | null> {
        return db.chatConnection.findFirst({ where: { id, tenantId: ctx.tenantId }, select: connectionSelect });
    }

    /** The connection as it stands, locked for a change of its state. */
    static async lockConnection(db: PrismaTx, ctx: Ctx, id: string): Promise<ChatConnectionRow | null> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM pm."ChatConnection" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1 ? ChatRepository.connection(db, ctx, id) : null;
    }

    static async countConnections(db: PrismaTx, ctx: Ctx): Promise<number> {
        return db.chatConnection.count({ where: { tenantId: ctx.tenantId } });
    }

    /** A connection by its Slack team, across workspaces: the receiver's one read before the workspace is known. No token. */
    static async bySlackTeam(db: PrismaTx, teamId: string) {
        return db.chatConnection.findUnique({
            where: { provider_providerWorkspaceId: { provider: 'SLACK', providerWorkspaceId: teamId } },
            select: { id: true, tenantId: true, state: true, tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true } } },
        });
    }

    /** The same, with the member who linked `slackUserId` there: an act's one read before the workspace is known (A38c). No token. */
    static async slackActorOf(db: PrismaTx, teamId: string, slackUserId: string) {
        return db.chatConnection.findUnique({
            where: { provider_providerWorkspaceId: { provider: 'SLACK', providerWorkspaceId: teamId } },
            select: {
                id: true,
                tenantId: true,
                state: true,
                tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true, defaultLocale: true } },
                identities: { where: { providerUserId: slackUserId }, take: 1, select: { id: true, userId: true } },
            },
        });
    }

    static async createConnected(db: PrismaTx, ctx: Ctx, teamId: string, data: ChatInstallData): Promise<string> {
        return (await db.chatConnection.create({ data: { tenantId: ctx.tenantId, provider: 'SLACK', providerWorkspaceId: teamId, state: 'CONNECTED', ...data }, select: { id: true } })).id;
    }

    /** Installed again into the same Slack workspace: connected, with the new token. */
    static async reconnect(db: PrismaTx, ctx: Ctx, id: string, data: ChatInstallData): Promise<void> {
        await db.chatConnection.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { ...data, connectedAt: new Date(), state: 'CONNECTED', stopReason: null, version: { increment: 1 } } });
    }

    /** Slack stopped it: the token goes in the same write. 0 when it was not connected, or was connected again after `asOf`. */
    static async stopAtProvider(db: PrismaTx, ctx: Ctx, id: string, reason: ChatConnectionStopReason, asOf: Date): Promise<number> {
        const r = await db.chatConnection.updateMany({ where: { id, tenantId: ctx.tenantId, state: 'CONNECTED', connectedAt: { lte: asOf } }, data: { state: 'REMOVED_AT_PROVIDER', stopReason: reason, tokenEncrypted: null, version: { increment: 1 } } });
        return r.count;
    }

    /** A person disconnected it: the token is kept for the teardown's `apps.uninstall`. */
    static async markDisconnecting(db: PrismaTx, ctx: Ctx, id: string, from: ChatConnectionState): Promise<void> {
        await db.chatConnection.updateMany({ where: { id, tenantId: ctx.tenantId, state: from }, data: { state: 'DISCONNECTING', stopReason: null, version: { increment: 1 } } });
    }

    /** The token a connection works with, or null when it is not connected (A38c). */
    static async connectedTokenOf(db: PrismaTx, ctx: Ctx, id: string): Promise<string | null> {
        return (await db.chatConnection.findFirst({ where: { id, tenantId: ctx.tenantId, state: 'CONNECTED' }, select: { tokenEncrypted: true } }))?.tokenEncrypted ?? null;
    }

    /** The token of a connection being disconnected: undefined when it is not one, null when it holds none. */
    static async teardownTokenOf(db: PrismaTx, ctx: Ctx, id: string): Promise<string | null | undefined> {
        return (await db.chatConnection.findFirst({ where: { id, tenantId: ctx.tenantId, state: 'DISCONNECTING' }, select: { tokenEncrypted: true } }))?.tokenEncrypted;
    }

    /** Remove a connection being disconnected; its links go with it. */
    static async deleteDisconnecting(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        return (await db.chatConnection.deleteMany({ where: { id, tenantId: ctx.tenantId, state: 'DISCONNECTING' } })).count;
    }

    /**
     * Slack was heard from, written at most once a minute: a write a request
     * would contend on the row for nothing. Raw, so it leaves no audit entry.
     */
    static async touchReceived(db: PrismaTx, ctx: Ctx, id: string, at: Date): Promise<void> {
        await db.$executeRaw`
            UPDATE pm."ChatConnection" SET "lastReceivedAt" = ${at}
             WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId}
               AND ("lastReceivedAt" IS NULL OR "lastReceivedAt" < ${new Date(at.getTime() - 60_000)})`;
    }

    // ─── Linked accounts ─────────────────────────────────────────────

    /** Whose link a Slack user is, in one connection. */
    static async identityOfSlackUser(db: PrismaTx, ctx: Ctx, connectionId: string, providerUserId: string) {
        return db.chatIdentity.findFirst({ where: { tenantId: ctx.tenantId, connectionId, providerUserId }, select: { id: true, userId: true } });
    }

    /** Its member did something from Slack, written at most once a minute. Raw, so it leaves no audit entry. */
    static async touchActed(db: PrismaTx, ctx: Ctx, identityId: string, at: Date): Promise<void> {
        await db.$executeRaw`
            UPDATE pm."ChatIdentity" SET "lastActedAt" = ${at}
             WHERE "id" = ${identityId} AND "tenantId" = ${ctx.tenantId}
               AND ("lastActedAt" IS NULL OR "lastActedAt" < ${new Date(at.getTime() - 60_000)})`;
    }

    /** The member's own links, at most one a connection. */
    static async identitiesOfUser(db: PrismaTx, ctx: Ctx, userId: string) {
        return db.chatIdentity.findMany({ where: { tenantId: ctx.tenantId, userId }, take: CHAT_CONNECTION_LIMIT * 2, select: { id: true, connectionId: true, linkedAt: true, lastActedAt: true } });
    }

    static async identity(db: PrismaTx, ctx: Ctx, id: string) {
        return db.chatIdentity.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { id: true, connectionId: true, userId: true } });
    }

    /** A page of a connection's links, oldest first, one more than the page. */
    static async identitiesOfConnection(db: PrismaTx, ctx: Ctx, connectionId: string, after: Record<string, unknown>) {
        return db.chatIdentity.findMany({
            where: { tenantId: ctx.tenantId, connectionId, ...after },
            orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
            take: CHAT_IDENTITY_PAGE + 1,
            select: { id: true, userId: true, linkedAt: true, lastActedAt: true },
        });
    }

    /** How many members each connection has linked. */
    static async identityCounts(db: PrismaTx, ctx: Ctx, connectionIds: readonly string[]): Promise<Map<string, number>> {
        if (connectionIds.length === 0) return new Map();
        const rows = await db.chatIdentity.groupBy({ by: ['connectionId'], where: { tenantId: ctx.tenantId, connectionId: { in: [...connectionIds] } }, _count: { _all: true } });
        return new Map(rows.map((r) => [r.connectionId, r._count._all]));
    }

    static async createIdentity(db: PrismaTx, ctx: Ctx, data: { connectionId: string; userId: string; providerUserId: string }): Promise<string> {
        return (await db.chatIdentity.create({ data: { tenantId: ctx.tenantId, ...data }, select: { id: true } })).id;
    }

    static async deleteIdentity(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        return (await db.chatIdentity.deleteMany({ where: { id, tenantId: ctx.tenantId } })).count;
    }

    /** These members' links in the workspace: a sign-out of all their sessions. */
    static async deleteIdentitiesOfUsers(db: PrismaTx, ctx: Ctx, userIds: readonly string[]): Promise<number> {
        return (await db.chatIdentity.deleteMany({ where: { tenantId: ctx.tenantId, userId: { in: [...userIds] } } })).count;
    }

    /** The workspaces these people linked a Slack account in, across workspaces: ids only. */
    static async workspacesLinkedBy(db: PrismaTx, userIds: readonly string[]): Promise<string[]> {
        const rows = await db.chatIdentity.findMany({ where: { userId: { in: [...userIds] } }, distinct: ['tenantId'], orderBy: { tenantId: 'asc' }, take: LINKED_WORKSPACES_MAX, select: { tenantId: true } });
        return rows.map((r) => r.tenantId);
    }

    // ─── Channels (A38e) ─────────────────────────────────────────────

    /** One workspace's channels are added in turn: the limit is counted before the insert. */
    static async lockWorkspaceChannels(db: PrismaTx, ctx: Ctx): Promise<void> {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pm-chat-channels:${ctx.tenantId}`}))`;
    }

    /** The workspace's channels, oldest first. */
    static async channels(db: PrismaTx, ctx: Ctx): Promise<ChatChannelRow[]> {
        return db.chatChannel.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: CHAT_CHANNEL_LIMIT, select: channelSelect });
    }

    /** The channels a rule names. */
    static async channelsByIds(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<ChatChannelRow[]> {
        if (ids.length === 0) return [];
        return db.chatChannel.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, orderBy: { id: 'asc' }, take: ids.length, select: channelSelect });
    }

    /** A connection's row for one Slack channel, whatever its state. */
    static async channelInSlack(db: PrismaTx, ctx: Ctx, connectionId: string, providerChannelId: string): Promise<ChatChannelRow | null> {
        return db.chatChannel.findFirst({ where: { tenantId: ctx.tenantId, connectionId, providerChannelId }, select: channelSelect });
    }

    static async countChannels(db: PrismaTx, ctx: Ctx, connectionId?: string): Promise<number> {
        return db.chatChannel.count({ where: { tenantId: ctx.tenantId, ...(connectionId ? { connectionId } : {}) } });
    }

    static async createChannel(db: PrismaTx, ctx: Ctx, data: { connectionId: string; providerChannelId: string; channelNameEncrypted: string; addedByUserId: string }): Promise<string> {
        return (await db.chatChannel.create({ data: { ...data, tenantId: ctx.tenantId }, select: { id: true } })).id;
    }

    /** A channel added again: posts reach it, with its name and who added it as now. */
    static async enableChannel(db: PrismaTx, ctx: Ctx, id: string, data: { channelNameEncrypted: string; addedByUserId: string }): Promise<void> {
        await db.chatChannel.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { ...data, status: 'ENABLED', removalReason: null, sharedOutside: false, version: { increment: 1 } } });
    }

    /** Posts stop reaching a channel that took them: removed for Slack's reason, or shared outside. The count is 0 when they had stopped already. */
    static async stopChannel(db: PrismaTx, ctx: Ctx, id: string, why: ChatChannelRemovalReason | 'SHARED_OUTSIDE'): Promise<number> {
        const change = why === 'SHARED_OUTSIDE' ? { sharedOutside: true } : { status: 'REMOVED' as const, removalReason: why };
        return (await db.chatChannel.updateMany({ where: { id, tenantId: ctx.tenantId, status: 'ENABLED', sharedOutside: false }, data: { ...change, version: { increment: 1 } } })).count;
    }

    static async deleteChannel(db: PrismaTx, ctx: Ctx, id: string): Promise<number> {
        return (await db.chatChannel.deleteMany({ where: { id, tenantId: ctx.tenantId } })).count;
    }
}
