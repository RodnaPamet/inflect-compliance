/**
 * A workspace's Slack connections (Islestone module A38b; Islestone's
 * `chat-connection.ts`, sub-phase 5.4a, same licensor; its ADR 0022 and owner
 * decisions 700, 701, 703 and 785).
 *
 *   - Read and changed under `pm_integrations.manage`, changed by a signed-in
 *     person alone (`policies/pm/chat.ts`), at most five a workspace.
 *   - Connecting exchanges Slack's code for the Slack workspace's bot token and
 *     stores it encrypted, with the scopes granted. An Enterprise Grid org-wide
 *     install is refused, and a Slack team another workspace connected is
 *     refused naming nothing: the unique index answers, never a read.
 *   - An install refused after Slack granted it is taken back
 *     (`apps.uninstall`), except the one another workspace holds: its token is
 *     the same app's in the same Slack workspace, so taking it back would
 *     disconnect them.
 *   - A disconnect moves the connection to DISCONNECTING, and its job calls
 *     `apps.uninstall`, then deletes the token, the links, the channels and the row.
 *   - Slack's own `app_uninstalled` and `tokens_revoked`, or a call it refuses
 *     for the token, stop the connection: its token is destroyed in the same
 *     write and whoever manages integrations is rung once.
 *
 * Every change is audited with ids and counts, never a name or a token.
 */
import type { ChatConnectionStopReason } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { exchangeSlackInstallCode, SlackRefusedError, slackInstallUrl, uninstallSlackApp } from '@/app-layer/integrations/providers/pm-chat/slack';
import { enqueue } from '@/app-layer/jobs/queue';
import { assertCanManageChatConnections, assertCanReadChatConnections, mayManageChatConnections } from '@/app-layer/policies/pm/chat';
import { CHAT_CONNECTION_LIMIT, CHAT_IDENTITY_PAGE, ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import { badRequest, ConflictError, NotFoundError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { CHAT_CONNECT_STATE_COOKIE, newChatNonces, sealChatState } from '@/lib/pm/chat/oauth-state';
import type { ChatCallbackOutcome, ChatConnectionData, ChatIdentityPage, ChatSettingsView } from '@/lib/pm/chat/types';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { buildKeysetWhere, computeKeysetPage, decodeCursor, InvalidCursorError, type KeysetOrder } from '@/lib/pm/pagination';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';

import { ringChatConnectionStopped } from './bells';

const IDENTITY_ORDER: KeysetOrder = { column: 'linkedAt', direction: 'asc', kind: 'date' };

const isUniqueViolation = (err: unknown): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';

// ─── Reads ────────────────────────────────────────────────────────────────

/** The settings page: the workspace's connections, each with how many members linked their account. */
export async function getChatSettings(ctx: RequestContext): Promise<ChatSettingsView> {
    await assertCanReadChatConnections(ctx);
    const connections = await runInPmReadContext(ctx, async (db): Promise<ChatConnectionData[]> => {
        const rows = await ChatRepository.connections(db, ctx);
        const linked = await ChatRepository.identityCounts(db, ctx, rows.map((r) => r.id));
        return rows.map((r) => ({
            id: r.id,
            provider: r.provider,
            name: r.workspaceNameEncrypted,
            state: r.state,
            stopReason: r.stopReason,
            connectedAt: r.connectedAt.toISOString(),
            lastReceivedAt: r.lastReceivedAt?.toISOString() ?? null,
            linkedAccounts: linked.get(r.id) ?? 0,
            version: r.version,
        }));
    });
    return { mayManage: mayManageChatConnections(ctx), connections, connectionLimit: CHAT_CONNECTION_LIMIT };
}

/** A connection's linked accounts, a page at a time, each by the member's name here. */
export async function listChatConnectionAccounts(ctx: RequestContext, connectionId: string, cursor?: string): Promise<ChatIdentityPage> {
    await assertCanReadChatConnections(ctx, connectionId);
    let after: Record<string, unknown> = {};
    try {
        if (cursor !== undefined) after = buildKeysetWhere(IDENTITY_ORDER, decodeCursor(cursor, IDENTITY_ORDER));
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('The cursor is not valid.', { reason: 'CURSOR_INVALID' });
        throw err;
    }
    return runInPmReadContext(ctx, async (db) => {
        if (!(await ChatRepository.connection(db, ctx, connectionId))) throw new NotFoundError('Slack connection not found.');
        const page = computeKeysetPage(await ChatRepository.identitiesOfConnection(db, ctx, connectionId, after), CHAT_IDENTITY_PAGE, IDENTITY_ORDER);
        const names = await PmMemberRepository.partiesOf(db, ctx, page.items.map((r) => r.userId));
        return {
            identities: page.items.map((r) => ({
                id: r.id,
                userId: r.userId,
                name: names.get(r.userId)?.name ?? null,
                linkedAt: r.linkedAt.toISOString(),
                lastActedAt: r.lastActedAt?.toISOString() ?? null,
            })),
            nextCursor: page.pageInfo.nextCursor ?? null,
        };
    });
}

// ─── Connect ──────────────────────────────────────────────────────────────

/**
 * "Connect Slack": Slack's authorize URL and the sealed state, bound to the
 * person and the workspace. The browser navigates to it, so the CSP is
 * unchanged. A connection Slack stopped does not count against the limit here:
 * installing the app again is how it comes back.
 */
export async function startSlackConnect(ctx: RequestContext, redirectUri: string): Promise<{ authorizeUrl: string; stateCookie: { name: string; value: string } }> {
    await assertCanManageChatConnections(ctx);
    const rows = await runInPmReadContext(ctx, (db) => ChatRepository.connections(db, ctx));
    if (rows.filter((r) => r.state !== 'REMOVED_AT_PROVIDER').length >= CHAT_CONNECTION_LIMIT) {
        throw new ConflictError(`A workspace connects at most ${CHAT_CONNECTION_LIMIT} Slack workspaces.`, { reason: 'CHAT_CONNECTION_LIMIT' });
    }
    if (!ctx.tenantSlug) throw new ConflictError('The workspace could not be named.', { reason: 'NO_WORKSPACE_SLUG' });
    const { nonce } = newChatNonces();
    return {
        authorizeUrl: slackInstallUrl({ state: nonce, redirectUri }),
        stateCookie: { name: CHAT_CONNECT_STATE_COOKIE, value: sealChatState({ purpose: 'connect', nonce, tenantSlug: ctx.tenantSlug, userId: ctx.userId }) },
    };
}

/** Thrown inside the transaction, so the connection it inserted goes with it. */
class ConnectionLimitReached extends Error {}

/**
 * The install callback's work, after the route checked the sealed state, its
 * single use and its person. The module and the key are asked again: the
 * callback is outside the workspace's tree, and ten minutes may have passed.
 */
export async function completeSlackConnect(ctx: RequestContext, input: { code: string; redirectUri: string }): Promise<ChatCallbackOutcome> {
    await assertTenantHoldsModule(ctx, 'PM');
    await assertCanManageChatConnections(ctx);
    let install;
    try {
        install = await exchangeSlackInstallCode(input);
    } catch (err) {
        if (!(err instanceof SlackRefusedError || err instanceof IntegrationAuthError)) throw err;
        logger.warn('slack refused an install', { component: 'pm-chat', tenantId: ctx.tenantId, code: err instanceof SlackRefusedError ? err.code : 'credential' });
        return 'refused';
    }
    if (install.appId && install.appId !== env.PM_SLACK_APP_ID) return 'wrong_app';

    const outcome = install.organisationWide ? 'org_install' : await storeInstall(ctx, install);
    if (outcome === 'org_install' || outcome === 'limit') {
        await uninstallSlackApp(install.botToken).catch((err: unknown) => {
            logger.warn('a refused slack install could not be taken back', { component: 'pm-chat', tenantId: ctx.tenantId, error: err instanceof Error ? err.name : 'unknown' });
        });
    }
    logger.info('slack install', { component: 'pm-chat', tenantId: ctx.tenantId, outcome, scopeCount: install.scopes.length });
    return outcome;
}

async function storeInstall(ctx: RequestContext, install: { teamId: string; teamName: string; botToken: string; scopes: string[] }): Promise<'connected' | 'disconnecting' | 'in_use' | 'limit'> {
    // The name is another product's text: made plain before it is stored.
    const data = {
        workspaceNameEncrypted: sanitizePlainText(install.teamName).trim().slice(0, 200) || install.teamId,
        tokenEncrypted: install.botToken,
        grantedScopes: install.scopes,
        connectedByUserId: ctx.userId,
    };
    try {
        return await runInPmContext(ctx, async (db) => {
            await ChatRepository.lockWorkspaceInstalls(db, ctx);
            const known = (await ChatRepository.connections(db, ctx)).find((c) => c.provider === 'SLACK' && c.providerWorkspaceId === install.teamId);
            const existing = known ? await ChatRepository.lockConnection(db, ctx, known.id) : null;
            if (existing?.state === 'DISCONNECTING') return 'disconnecting';
            let id: string;
            if (existing) {
                id = existing.id;
                await ChatRepository.reconnect(db, ctx, id, data);
            } else {
                // Inserted before it is counted: a Slack team another workspace holds
                // is `in_use`, never `limit`, whose install is taken back.
                id = await ChatRepository.createConnected(db, ctx, install.teamId, data);
                if ((await ChatRepository.countConnections(db, ctx)) > CHAT_CONNECTION_LIMIT) throw new ConnectionLimitReached();
            }
            await logEvent(db, ctx, {
                action: 'CHAT_CONNECTED',
                entityType: 'ChatConnection',
                entityId: id,
                details: existing ? 'Connected Slack again' : 'Connected Slack',
                detailsJson: { category: 'entity_lifecycle', entityName: 'ChatConnection', operation: existing ? 'updated' : 'created' },
                metadata: { provider: 'SLACK', scopeCount: install.scopes.length, reconnected: Boolean(existing) },
            });
            return 'connected';
        });
    } catch (err) {
        if (err instanceof ConnectionLimitReached) return 'limit';
        if (isUniqueViolation(err)) return 'in_use';
        throw err;
    }
}

// ─── Disconnect ───────────────────────────────────────────────────────────

/** The teardown's job id, a quarter of an hour wide: a failed one can be queued again. */
export const chatTeardownJobId = (connectionId: string, now: number = Date.now()): string => `pm-chat-teardown-${connectionId}-${Math.floor(now / 900_000)}`;

async function enqueueTeardown(tenantId: string, connectionId: string): Promise<void> {
    try {
        await enqueue('pm-chat-teardown', { tenantId, connectionId }, { jobId: chatTeardownJobId(connectionId) });
    } catch (err) {
        logger.warn('a slack teardown could not be queued; disconnecting again queues it', { component: 'pm-chat', tenantId, connectionId, error: err instanceof Error ? err.name : 'unknown' });
    }
}

/** "Disconnect": DISCONNECTING, and its teardown queued. Asked again while it runs, it is queued again. */
export async function disconnectChatConnection(ctx: RequestContext, connectionId: string): Promise<{ state: 'DISCONNECTING' }> {
    await assertCanManageChatConnections(ctx, connectionId);
    await runInPmContext(ctx, async (db) => {
        const row = await ChatRepository.lockConnection(db, ctx, connectionId);
        if (!row) throw new NotFoundError('Slack connection not found.');
        if (row.state === 'DISCONNECTING') return;
        await ChatRepository.markDisconnecting(db, ctx, connectionId, row.state);
        await logEvent(db, ctx, {
            action: 'CHAT_DISCONNECTED',
            entityType: 'ChatConnection',
            entityId: connectionId,
            details: 'Disconnected Slack',
            detailsJson: { category: 'status_change', entityName: 'ChatConnection', fromStatus: row.state, toStatus: 'DISCONNECTING' },
            metadata: { provider: row.provider },
        });
    });
    await enqueueTeardown(ctx.tenantId, connectionId);
    return { state: 'DISCONNECTING' };
}

export type ChatTeardownOutcome = 'removed' | 'nothing' | 'closed';

/**
 * The `pm-chat-teardown` job: `apps.uninstall`, which revokes the token, then the
 * token, the links and the connection. Slack failing throws, for the queue's
 * retry. While Slack is closed on the deployment nothing is called and the
 * connection waits.
 */
export async function runChatTeardown(input: { tenantId: string; connectionId: string }): Promise<ChatTeardownOutcome> {
    if (!isPmSlackAvailable()) return 'closed';
    const ctx = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-chat-teardown', discriminator: input.connectionId });
    const token = await runInPmReadContext(ctx, (db) => ChatRepository.teardownTokenOf(db, ctx, input.connectionId));
    if (token === undefined) return 'nothing';
    const uninstall = token ? await uninstallSlackApp(token) : 'no_token';
    const removed = await runInPmContext(ctx, async (db) => {
        const linked = (await ChatRepository.identityCounts(db, ctx, [input.connectionId])).get(input.connectionId) ?? 0;
        const channels = await ChatRepository.countChannels(db, ctx, input.connectionId);
        if ((await ChatRepository.deleteDisconnecting(db, ctx, input.connectionId)) === 0) return false;
        await logEvent(db, ctx, {
            action: 'CHAT_TORN_DOWN',
            entityType: 'ChatConnection',
            entityId: input.connectionId,
            details: 'Removed a Slack connection, its linked accounts and its channels',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChatConnection', operation: 'deleted' },
            metadata: { provider: 'SLACK', linkedAccountsRemoved: linked, channelsRemoved: channels, uninstall },
        });
        return true;
    });
    logger.info('slack connection torn down', { component: 'pm-chat', tenantId: input.tenantId, connectionId: input.connectionId, uninstall, removed });
    return removed ? 'removed' : 'nothing';
}

// ─── Stopped at Slack ─────────────────────────────────────────────────────

/**
 * Slack stopped the connection as of a moment: the token destroyed in the same
 * write, and whoever manages integrations rung once. A connection already
 * stopped, or connected again since, changes nothing.
 */
export async function stopChatConnection(input: { tenantId: string; connectionId: string; reason: ChatConnectionStopReason; asOf: Date }): Promise<'stopped' | 'unchanged'> {
    const { connectionId, reason } = input;
    const ctx = await buildTenantSystemJobContext({ tenantId: input.tenantId, job: 'pm-chat-event', discriminator: connectionId });
    return runInPmContext(ctx, async (db) => {
        const row = await ChatRepository.lockConnection(db, ctx, connectionId);
        if (!row || (await ChatRepository.stopAtProvider(db, ctx, connectionId, reason, input.asOf)) === 0) return 'unchanged';
        await logEvent(db, ctx, {
            action: 'CHAT_STOPPED',
            entityType: 'ChatConnection',
            entityId: connectionId,
            details: 'Slack stopped the connection',
            detailsJson: { category: 'status_change', entityName: 'ChatConnection', fromStatus: 'CONNECTED', toStatus: 'REMOVED_AT_PROVIDER' },
            metadata: { provider: 'SLACK', reason },
        });
        ringChatConnectionStopped(db, ctx, { id: connectionId, name: row.workspaceNameEncrypted }, new Date());
        logger.info('slack stopped a connection', { component: 'pm-chat', tenantId: input.tenantId, connectionId, reason });
        return 'stopped';
    });
}
