/**
 * Members' linked Slack accounts (Islestone module A38b; Islestone's
 * `chat-identity.ts`, sub-phase 5.4a, same licensor; its ADR 0022 and owner
 * decisions 704 and 705).
 *
 *   - Begun here by the signed-in member (`pm_work_items.view`), never from
 *     Slack, and proved by signing in with Slack: the verified ID token's Slack
 *     team must be one this workspace connected. Only the Slack user's id is
 *     kept: no token, address, name or profile.
 *   - One link a member and one member a Slack user, in each connection. A Slack
 *     user somebody else linked is refused naming nobody.
 *   - Ended by the member, by whoever manages integrations, with the connection,
 *     with the membership, by "Sign out of all sessions" and by an
 *     administrator revoking a member's or everybody's sessions
 *     (`endChatLinks`). "Sign out other sessions" keeps them.
 *
 * Audited with ids alone, never a Slack id.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { signInWithSlack, slackOpenIdUrl, SlackRefusedError } from '@/app-layer/integrations/providers/pm-chat/slack';
import { assertCanLinkChatAccount, assertCanManageChatConnections } from '@/app-layer/policies/pm/chat';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { ConflictError, forbidden, NotFoundError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { CHAT_LINK_STATE_COOKIE, newChatNonces, sealChatState } from '@/lib/pm/chat/oauth-state';
import type { ChatCallbackOutcome, MyChatAccountsView } from '@/lib/pm/chat/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { IdTokenRefusedError } from '@/lib/security/oidc-client';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';

import { withPmRowsVisible } from './pm-rows-visible';
import { mayOnlyReadPm } from './policy';

const isUniqueViolation = (err: unknown): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';

/** The member's own page: each Slack workspace this workspace connected, and their link to it. */
export async function getMyChatAccounts(ctx: RequestContext): Promise<MyChatAccountsView> {
    await assertCanLinkChatAccount(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const connections = await ChatRepository.connections(db, ctx);
        const links = new Map((await ChatRepository.identitiesOfUser(db, ctx, ctx.userId)).map((l) => [l.connectionId, l]));
        return {
            accounts: connections
                .filter((c) => c.state !== 'DISCONNECTING')
                .map((c) => {
                    const link = links.get(c.id);
                    return {
                        connectionId: c.id,
                        provider: c.provider,
                        name: c.workspaceNameEncrypted,
                        state: c.state,
                        identity: link ? { id: link.id, linkedAt: link.linkedAt.toISOString(), lastActedAt: link.lastActedAt?.toISOString() ?? null } : null,
                    };
                }),
        };
    });
}

/** "Link": Sign in with Slack's authorize URL for the connection's Slack workspace, and the sealed state with OpenID's nonce. */
export async function startSlackLink(ctx: RequestContext, connectionId: string, redirectUri: string): Promise<{ authorizeUrl: string; stateCookie: { name: string; value: string } }> {
    await assertCanLinkChatAccount(ctx);
    const connection = await runInPmReadContext(ctx, (db) => ChatRepository.connection(db, ctx, connectionId));
    if (!connection) throw new NotFoundError('Slack connection not found.');
    if (connection.state !== 'CONNECTED') throw new ConflictError('This Slack workspace is not connected.', { reason: 'CHAT_NOT_CONNECTED' });
    if (!ctx.tenantSlug) throw new ConflictError('The workspace could not be named.', { reason: 'NO_WORKSPACE_SLUG' });
    const { nonce, oidcNonce } = newChatNonces();
    return {
        authorizeUrl: slackOpenIdUrl({ state: nonce, nonce: oidcNonce, redirectUri, teamId: connection.providerWorkspaceId }),
        stateCookie: { name: CHAT_LINK_STATE_COOKIE, value: sealChatState({ purpose: 'link', nonce, oidcNonce, tenantSlug: ctx.tenantSlug, userId: ctx.userId }) },
    };
}

/** The sign-in callback's work, after the route checked the sealed state, its single use and its person. */
export async function completeSlackLink(ctx: RequestContext, input: { code: string; oidcNonce: string; redirectUri: string }): Promise<ChatCallbackOutcome> {
    await assertTenantHoldsModule(ctx, 'PM');
    // Slack returns outside the module's own path, whose door refuses a write then.
    if (mayOnlyReadPm(ctx)) return 'read_only';
    await assertCanLinkChatAccount(ctx);
    let slack: { userId: string; teamId: string };
    try {
        slack = await signInWithSlack({ code: input.code, redirectUri: input.redirectUri, nonce: input.oidcNonce });
    } catch (err) {
        if (!(err instanceof IdTokenRefusedError || err instanceof SlackRefusedError || err instanceof IntegrationAuthError)) throw err;
        logger.warn('a slack sign-in was refused', { component: 'pm-chat', tenantId: ctx.tenantId, code: err instanceof SlackRefusedError ? err.code : err instanceof IdTokenRefusedError ? 'id_token' : 'credential' });
        return 'refused';
    }
    try {
        return await runInPmContext(ctx, async (db) => {
            const named = (await ChatRepository.connections(db, ctx)).find((c) => c.provider === 'SLACK' && c.providerWorkspaceId === slack.teamId);
            // Locked, so a disconnect or a stop in flight is seen first.
            const connection = named ? await ChatRepository.lockConnection(db, ctx, named.id) : null;
            if (connection?.state !== 'CONNECTED') return 'not_connected';
            if (!(await PmMemberRepository.lockActiveUserIds(db, ctx, null, [ctx.userId])).has(ctx.userId)) throw forbidden('Only an active member links a Slack account.');
            const theirs = await ChatRepository.identityOfSlackUser(db, ctx, connection.id, slack.userId);
            if (theirs) return theirs.userId === ctx.userId ? 'linked' : 'in_use';
            if ((await ChatRepository.identitiesOfUser(db, ctx, ctx.userId)).some((l) => l.connectionId === connection.id)) return 'already_linked';
            const id = await ChatRepository.createIdentity(db, ctx, { connectionId: connection.id, userId: ctx.userId, providerUserId: slack.userId });
            await logEvent(db, ctx, {
                action: 'CHAT_ACCOUNT_LINKED',
                entityType: 'ChatIdentity',
                entityId: id,
                details: 'Linked a Slack account',
                detailsJson: { category: 'entity_lifecycle', entityName: 'ChatIdentity', operation: 'created' },
                metadata: { provider: 'SLACK', connectionId: connection.id },
            });
            return 'linked';
        });
    } catch (err) {
        if (isUniqueViolation(err)) return 'in_use';
        throw err;
    }
}

/** "Unlink": the member's own link, or another member's by whoever manages integrations. */
export async function unlinkChatAccount(ctx: RequestContext, identityId: string): Promise<{ removed: true }> {
    await assertCanLinkChatAccount(ctx);
    const row = await runInPmReadContext(ctx, (db) => ChatRepository.identity(db, ctx, identityId));
    if (!row) throw new NotFoundError('Linked Slack account not found.');
    const own = row.userId === ctx.userId;
    if (!own) await assertCanManageChatConnections(ctx, row.connectionId);
    await runInPmContext(ctx, async (db) => {
        if ((await ChatRepository.deleteIdentity(db, ctx, identityId)) === 0) throw new NotFoundError('Linked Slack account not found.');
        await logEvent(db, ctx, {
            action: 'CHAT_ACCOUNT_UNLINKED',
            entityType: 'ChatIdentity',
            entityId: identityId,
            details: own ? 'Unlinked their Slack account' : "Removed a member's linked Slack account",
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChatIdentity', operation: 'deleted' },
            metadata: { provider: 'SLACK', connectionId: row.connectionId, own, ...(own ? {} : { memberUserId: row.userId }) },
        });
    });
    return { removed: true };
}

/**
 * These people were signed out everywhere (decision 705): their links end, in
 * the named workspace, or in every workspace they linked in, since a session is
 * the person's. Called after the sessions' commit through the module's
 * access-change hook, which logs a failure and never undoes the sign-out.
 */
export async function endChatLinks(userIds: readonly string[], onlyIn: string | null): Promise<number> {
    if (userIds.length === 0) return 0;
    const tenantIds = onlyIn ? [onlyIn] : await runWithoutRls({ reason: 'cross-tenant-sweep' }, (db) => ChatRepository.workspacesLinkedBy(db, userIds));
    let ended = 0;
    for (const tenantId of tenantIds) {
        const ctx = await buildTenantSystemJobContext({ tenantId, job: 'pm-chat-links-end' });
        ended += await runInPmContext(ctx, async (db) => {
            // Also where the module may only be read, or is gone: nobody's link outlives their signing out.
            const count = await withPmRowsVisible(db, () => ChatRepository.deleteIdentitiesOfUsers(db, ctx, userIds));
            if (count > 0) {
                await logEvent(db, ctx, {
                    action: 'CHAT_ACCOUNTS_ENDED',
                    entityType: 'Tenant',
                    entityId: tenantId,
                    details: `Ended ${count} linked Slack accounts with their sessions`,
                    detailsJson: { category: 'entity_lifecycle', entityName: 'ChatIdentity', operation: 'deleted' },
                    metadata: { provider: 'SLACK', count, ...(userIds.length === 1 ? { memberUserId: userIds[0]! } : {}) },
                });
            }
            return count;
        });
    }
    return ended;
}
