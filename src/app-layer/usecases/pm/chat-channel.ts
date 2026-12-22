/**
 * The Slack channels automation rules post to (Islestone module A38e;
 * Islestone's `chat-channel.ts`, sub-phase 5.4b, same licensor; its ADR 0022 and
 * owner decisions 711, 712 and 790 to 795).
 *
 *   - A channel is added where it is: `/islestone channel add`, by a linked member
 *     who manages integrations, in a channel the app was invited to. Slack is
 *     asked first, and one it does not say is the organisation's own is refused.
 *     At most fifty a workspace.
 *   - It is removed there, or in Settings, by the same people. A rule that still
 *     names it fails until somebody changes the rule.
 *   - A rule's notice queues one post a channel (`queueChannelPosts`), which
 *     `chat-channel-post.ts` makes. Where Slack says a channel no longer takes
 *     them, its posts stop and whoever manages integrations is rung once
 *     (`stopChatChannel`).
 *
 * Every change is audited with ids and codes, never a channel's name.
 */
import type { ChatChannelRemovalReason } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { slackChannelInfo } from '@/app-layer/integrations/providers/pm-chat/slack';
import { enqueue } from '@/app-layer/jobs/queue';
import type { JobPayload } from '@/app-layer/jobs/types';
import { assertCanManageChatConnections, assertCanReadChatConnections, mayManageChatConnections } from '@/app-layer/policies/pm/chat';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { CHAT_CHANNEL_LIMIT, ChatRepository, type ChatChannelRow } from '@/app-layer/repositories/pm/ChatRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { NotFoundError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { parseActionConfig, type NotifyActionConfig } from '@/lib/pm/automation/action-config';
import type { ChatChannelData, ChatChannelsView } from '@/lib/pm/chat/types';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ringChatChannelStopped } from './bells';

/** Slack's public and private channels; a direct message (`D…`) is not one. */
const CHANNEL_ID = /^[CG][A-Z0-9]{2,30}$/;

/** Whether a rule's post reaches the channel now. */
export const takesPosts = (row: Pick<ChatChannelRow, 'status' | 'sharedOutside' | 'connection'>): boolean => row.status === 'ENABLED' && !row.sharedOutside && row.connection.state === 'CONNECTED';

/** A stored rule's notice; null for another action, or one that no longer reads as a notice. */
export function noticeOfRule(rule: { actionType: string; actionConfigJson: string }): NotifyActionConfig | null {
    if (rule.actionType !== 'NOTIFY') return null;
    try {
        const action = parseActionConfig('NOTIFY', JSON.parse(rule.actionConfigJson));
        return action?.actionType === 'NOTIFY' ? action.config : null;
    } catch {
        return null;
    }
}

// ─── Read and remove ──────────────────────────────────────────────────────

/** The channels, for Settings and the rule builder: each with who added it, whether a post reaches it and the live rules that name it. */
export async function listChatChannels(ctx: RequestContext): Promise<ChatChannelsView> {
    await assertCanReadChatConnections(ctx);
    const channels = await runInPmReadContext(ctx, async (db): Promise<ChatChannelData[]> => {
        const rows = await ChatRepository.channels(db, ctx);
        if (rows.length === 0) return [];
        const rules = (await AutomationRuleRepository.liveNotices(db, ctx)).flatMap((rule) => (noticeOfRule(rule)?.chatChannelIds ?? []).map((channelId) => ({ channelId, projectId: rule.projectId })));
        const seen = await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), [...new Set(rules.flatMap((r) => r.projectId ?? []))]);
        const projectNames = new Map(seen.map((p) => [p.id, p.name]));
        const people = await PmMemberRepository.partiesOf(db, ctx, [...new Set(rows.map((r) => r.addedByUserId))]);
        return rows.map((r) => {
            const naming = rules.filter((rule) => rule.channelId === r.id);
            const projects = new Set(naming.flatMap((rule) => (rule.projectId ? (projectNames.get(rule.projectId) ?? []) : [])));
            return {
                id: r.id,
                connectionId: r.connectionId,
                name: r.channelNameEncrypted,
                status: r.status,
                removalReason: r.removalReason,
                sharedOutside: r.sharedOutside,
                postable: takesPosts(r),
                addedBy: people.get(r.addedByUserId)?.name ?? null,
                addedAt: r.createdAt.toISOString(),
                rules: { count: naming.length, ofWorkspace: naming.filter((rule) => rule.projectId === null).length, projects: [...projects].sort((a, b) => a.localeCompare(b)) },
            };
        });
    });
    return { channels, mayManage: mayManageChatConnections(ctx) };
}

/** Delete one channel of the workspace, audited; false when it is gone already. */
async function removeInTx(db: PrismaTx, ctx: RequestContext, row: Pick<ChatChannelRow, 'id' | 'connectionId'>): Promise<boolean> {
    if ((await ChatRepository.deleteChannel(db, ctx, row.id)) === 0) return false;
    await logEvent(db, ctx, {
        action: 'CHAT_CHANNEL_REMOVED',
        entityType: 'ChatChannel',
        entityId: row.id,
        details: 'Removed a Slack channel',
        detailsJson: { category: 'entity_lifecycle', entityName: 'ChatChannel', operation: 'deleted' },
        metadata: { provider: 'SLACK', connectionId: row.connectionId },
    });
    return true;
}

/** "Remove" in Settings. */
export async function removeChatChannel(ctx: RequestContext, channelId: string): Promise<{ removed: true }> {
    await assertCanManageChatConnections(ctx, channelId);
    await runInPmContext(ctx, async (db) => {
        const [row] = await ChatRepository.channelsByIds(db, ctx, [channelId]);
        if (!row || !(await removeInTx(db, ctx, row))) throw new NotFoundError('Chat channel not found.');
    });
    return { removed: true };
}

// ─── From Slack ───────────────────────────────────────────────────────────

/** The linked member's command in a channel: `ctx` carries `via: 'slack'`. */
export interface ChannelCommand {
    ctx: RequestContext;
    connectionId: string;
    channel: string;
}

export type AddChannelOutcome = 'channelAdded' | 'channelAlreadyAdded' | 'channelNotAChannel' | 'channelInviteFirst' | 'channelShared' | 'channelArchived' | 'channelLimit' | 'failed';
export type RemoveChannelOutcome = 'channelRemoved' | 'channelNotAdded';

/** `/islestone channel add`. Slack's word on the channel first, then one transaction. A caller without the key throws, audited. */
export async function addChannelFromSlack({ ctx, connectionId, channel }: ChannelCommand): Promise<AddChannelOutcome> {
    await assertCanManageChatConnections(ctx, connectionId);
    if (!CHANNEL_ID.test(channel)) return 'channelNotAChannel';
    const token = await runInPmReadContext(ctx, (db) => ChatRepository.connectedTokenOf(db, ctx, connectionId));
    if (!token) return 'failed';
    const info = await slackChannelInfo(token, channel);
    if (info.state === 'refused') {
        logger.warn('slack refused to describe a channel', { component: 'pm-chat', tenantId: ctx.tenantId, connectionId, code: info.code });
        return 'failed';
    }
    if (info.state === 'archived') return 'channelArchived';
    if (info.state === 'shared') return 'channelShared';
    if (info.state === 'gone' || !info.isMember) return 'channelInviteFirst';
    // The name is another product's text: made plain before it is stored.
    const data = { channelNameEncrypted: sanitizePlainText(info.name ?? '').trim().slice(0, 200) || channel, addedByUserId: ctx.userId };
    return runInPmContext(ctx, async (db) => {
        await ChatRepository.lockWorkspaceChannels(db, ctx);
        const known = await ChatRepository.channelInSlack(db, ctx, connectionId, channel);
        if (known?.status === 'ENABLED' && !known.sharedOutside) return 'channelAlreadyAdded';
        if (!known && (await ChatRepository.countChannels(db, ctx)) >= CHAT_CHANNEL_LIMIT) return 'channelLimit';
        if (known) await ChatRepository.enableChannel(db, ctx, known.id, data);
        const id = known?.id ?? (await ChatRepository.createChannel(db, ctx, { connectionId, providerChannelId: channel, ...data }));
        await logEvent(db, ctx, {
            action: 'CHAT_CHANNEL_ADDED',
            entityType: 'ChatChannel',
            entityId: id,
            details: known ? 'Added a Slack channel again' : 'Added a Slack channel for automation rules',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChatChannel', operation: known ? 'updated' : 'created' },
            metadata: { provider: 'SLACK', connectionId },
        });
        return 'channelAdded';
    });
}

/** `/islestone channel remove`, by whoever may add one. */
export async function removeChannelFromSlack({ ctx, connectionId, channel }: ChannelCommand): Promise<RemoveChannelOutcome> {
    await assertCanManageChatConnections(ctx, connectionId);
    return runInPmContext(ctx, async (db) => {
        const row = await ChatRepository.channelInSlack(db, ctx, connectionId, channel);
        return row && (await removeInTx(db, ctx, row)) ? 'channelRemoved' : 'channelNotAdded';
    });
}

// ─── A notice's posts ─────────────────────────────────────────────────────

/** What became of one channel a rule names: its post queued, or why not. */
export type ChannelPostResult = 'queued' | 'CHAT_CHANNEL_GONE' | 'CHAT_CHANNEL_SHARED' | 'CHAT_UNAVAILABLE' | 'CHAT_POST_NOT_QUEUED';

export type ChannelPost = JobPayload<'pm-chat-channel-post'>;

/** One post's job, by its execution, channel and attempt: an execution run twice posts once. */
export const chatPostJobId = (post: Pick<ChannelPost, 'executionId' | 'channelId' | 'attempt'>): string => `pm-chat-post-${post.executionId}-${post.channelId}-${post.attempt}`;

/** Queue one post for each channel a rule names that takes one now. Never throws. */
export async function queueChannelPosts(ctx: RequestContext, channelIds: readonly string[], about: Omit<ChannelPost, 'tenantId' | 'channelId' | 'attempt'>): Promise<ChannelPostResult[]> {
    if (!isPmSlackAvailable()) return channelIds.map(() => 'CHAT_UNAVAILABLE');
    const rows = new Map((await runInPmReadContext(ctx, (db) => ChatRepository.channelsByIds(db, ctx, channelIds))).map((r) => [r.id, r]));
    return Promise.all(
        channelIds.map(async (channelId): Promise<ChannelPostResult> => {
            const row = rows.get(channelId);
            if (!row || row.status === 'REMOVED') return 'CHAT_CHANNEL_GONE';
            if (row.sharedOutside) return 'CHAT_CHANNEL_SHARED';
            if (!takesPosts(row)) return 'CHAT_UNAVAILABLE';
            const post: ChannelPost = { tenantId: ctx.tenantId, channelId, attempt: 1, ...about };
            try {
                await enqueue('pm-chat-channel-post', post, { jobId: chatPostJobId(post) });
                return 'queued';
            } catch (err) {
                logger.warn('a slack post could not be queued', { component: 'pm-chat', tenantId: ctx.tenantId, channelId, error: err instanceof Error ? err.name : 'unknown' });
                return 'CHAT_POST_NOT_QUEUED';
            }
        }),
    );
}

export type ChannelStop = ChatChannelRemovalReason | 'SHARED_OUTSIDE';

/** Slack said a channel no longer takes posts: they stop, audited, and whoever manages integrations is rung once. */
export async function stopChatChannel(ctx: RequestContext, channelId: string, why: ChannelStop, executionId: string): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        if ((await ChatRepository.stopChannel(db, ctx, channelId, why)) === 0) return;
        const shared = why === 'SHARED_OUTSIDE';
        await logEvent(db, ctx, {
            action: shared ? 'CHAT_CHANNEL_SHARED' : 'CHAT_CHANNEL_REMOVED',
            entityType: 'ChatChannel',
            entityId: channelId,
            details: shared ? 'A Slack channel is shared outside the organisation: its posts stopped' : 'Slack no longer takes posts to a channel',
            detailsJson: { category: 'status_change', entityName: 'ChatChannel', fromStatus: 'ENABLED', toStatus: shared ? 'SHARED_OUTSIDE' : 'REMOVED' },
            metadata: { provider: 'SLACK', reason: why, executionId },
        });
        ringChatChannelStopped(db, ctx, { id: channelId, why }, new Date());
    });
}
