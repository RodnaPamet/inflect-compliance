/**
 * One automation rule's post to one Slack channel (Islestone module A38e;
 * Islestone's `runChatChannelPost`, sub-phase 5.4b, same licensor; its owner
 * decisions 710, 712, 791, 794 and 795): the `pm-chat-channel-post` job.
 *
 * The post is made of what is true when it is sent: the rule's words as they are
 * now, the item's preview (its key, title, state, assignee, due date and
 * project), and Slack's own word on the channel. A rule archived or changed so
 * that it no longer names the channel posts nothing, and a project's rule only
 * its own project's items. It acts as the rule does, with the two reads every
 * execution has.
 *
 * A throttle, an outage and a lost answer are tried again, three times in all,
 * each attempt its own job, so a post whose answer was lost can come twice. Any
 * other answer is final. The execution said "queued" and is not written again:
 * the result is the job's, and a log line's by its code. A post is never stored.
 */
import { IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { postToSlackChannel, slackChannelInfo, slackTokenGone } from '@/app-layer/integrations/providers/pm-chat/slack';
import { enqueue } from '@/app-layer/jobs/queue';
import { appLink } from '@/app-layer/notifications/app-link';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import type { RequestContext } from '@/app-layer/types';
import { readWorkspaceLocale } from '@/lib/i18n/workspace-text';
import { logger } from '@/lib/observability/logger';
import { NOTICE_WORDS_MAX } from '@/lib/pm/automation/action-config';
import { AUTOMATION_READ_KEYS } from '@/lib/pm/automation/action-keys';
import { channelPost } from '@/lib/pm/chat/slack/blocks';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { readItemSnapshot, renderPlaceholders } from './automation-actions';
import { automationContext, automationEngineContext } from './automation-context';
import { chatWords, stopWhereTokenGone } from './chat-actor';
import { chatPostJobId, noticeOfRule, stopChatChannel, takesPosts, type ChannelPost, type ChannelStop } from './chat-channel';
import { previewFieldsOf } from './chat-preview';

/** A post is tried this many times in all. */
export const CHAT_POST_ATTEMPTS = 3;
/** The wait after an outage, by the attempt that met it. */
const AFTER_OUTAGE_S: Readonly<Record<number, number>> = { 1: 5, 2: 30 };
/** A throttle's `Retry-After` is honoured up to this. */
const RETRY_AFTER_MAX_S = 60;

export type ChannelPostOutcome = 'closed' | 'nothing' | 'posted' | 'retried' | 'stopped' | 'failed';

/** What Slack's code says of the channel. */
const STOPS: Readonly<Record<string, ChannelStop>> = { not_in_channel: 'NOT_IN_CHANNEL', channel_not_found: 'CHANNEL_NOT_FOUND', is_archived: 'ARCHIVED' };

/** The rule, the channel and its token as they are now; null when the rule no longer posts there, or the channel takes no post. */
async function readPost(engine: RequestContext, post: ChannelPost) {
    return runInPmReadContext(engine, async (db) => {
        const rule = await AutomationRuleRepository.getRow(db, engine, post.ruleId);
        const [channel] = await ChatRepository.channelsByIds(db, engine, [post.channelId]);
        const notice = rule && !rule.deletedAt ? noticeOfRule(rule) : null;
        if (!notice?.chatChannelIds.includes(post.channelId) || !channel || !takesPosts(channel)) return null;
        const token = await ChatRepository.connectedTokenOf(db, engine, channel.connectionId);
        return token ? { words: notice.words, projectId: rule!.projectId, channel, token, locale: await readWorkspaceLocale(db, engine.tenantId) } : null;
    });
}

async function again(post: ChannelPost, seconds: number): Promise<ChannelPostOutcome> {
    if (post.attempt >= CHAT_POST_ATTEMPTS) return 'failed';
    const next = { ...post, attempt: post.attempt + 1 };
    await enqueue('pm-chat-channel-post', next, { jobId: chatPostJobId(next), delay: Math.round(seconds * 1000) });
    return 'retried';
}

/** Ask Slack about the channel, then post: null once it is there, a reason to stop, or a code that is final. */
async function send(token: string, channel: string, message: ReturnType<typeof channelPost>): Promise<{ stop: ChannelStop } | { code: string } | null> {
    const info = await slackChannelInfo(token, channel);
    if (info.state === 'refused') return { code: info.code ?? 'unrecognised' };
    if (info.state === 'shared') return { stop: 'SHARED_OUTSIDE' };
    if (info.state === 'archived') return { stop: 'ARCHIVED' };
    if (info.state === 'gone') return { stop: 'CHANNEL_NOT_FOUND' };
    if (!info.isMember) return { stop: 'NOT_IN_CHANNEL' };
    const code = await postToSlackChannel(token, channel, message);
    if (code === null) return null;
    return STOPS[code] ? { stop: STOPS[code] } : { code };
}

export async function runChatChannelPost(post: ChannelPost): Promise<ChannelPostOutcome> {
    if (!isPmSlackAvailable()) return 'closed';
    const engine = await automationEngineContext(post.tenantId);
    const asOf = new Date();
    const read = await readPost(engine, post);
    if (!read || !engine.tenantSlug) return 'nothing';
    const ctx = await automationContext(engine, AUTOMATION_READ_KEYS, { ruleId: post.ruleId, executionId: post.executionId, rootExecutionId: post.executionId, depth: 0 });
    const item = post.workItemId ? await readItemSnapshot(ctx, post.workItemId) : null;
    // Gone, or of another project than the rule's: nothing of it is posted.
    if (post.workItemId && (!item || (read.projectId && item.projectId !== read.projectId))) return 'nothing';
    const words = sanitizePlainText(renderPlaceholders(read.words, item)).trim().slice(0, NOTICE_WORDS_MAX);
    if (!words) return 'nothing';
    const fields = item ? ((await previewFieldsOf(ctx, engine.tenantSlug, read.locale, [item.id])).get(item.id) ?? null) : null;
    const pageUrl = !item && post.pageId ? appLink(`/t/${engine.tenantSlug}/pm/pages/${encodeURIComponent(post.pageId)}`) : null;
    const about = { component: 'pm-chat', tenantId: post.tenantId, channelId: post.channelId, executionId: post.executionId, attempt: post.attempt };
    try {
        const refused = await send(read.token, read.channel.providerChannelId, channelPost(await chatWords(read.locale), { words, item: fields, pageUrl }));
        if (!refused) return 'posted';
        if ('stop' in refused) {
            await stopChatChannel(engine, post.channelId, refused.stop, post.executionId);
            return 'stopped';
        }
        logger.warn('slack refused a post', { ...about, code: refused.code });
        return 'failed';
    } catch (err) {
        logger.warn('a slack post did not go through', { ...about, error: err instanceof Error ? err.name : 'unknown' });
        if (slackTokenGone(err)) {
            await stopWhereTokenGone(err, { tenantId: post.tenantId, connectionId: read.channel.connectionId, asOf });
            return 'failed';
        }
        if (err instanceof IntegrationRateLimitedError) return again(post, Math.min(Math.max((err.retryAfterMs ?? 0) / 1000, 1), RETRY_AFTER_MAX_S));
        return again(post, AFTER_OUTAGE_S[post.attempt] ?? 30);
    }
}
