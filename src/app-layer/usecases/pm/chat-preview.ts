/**
 * Previews of work items linked in Slack (Islestone module A38c; Islestone's
 * `chat-slack.ts`, sub-phase 5.4a, same licensor; its owner decisions 708, 709,
 * 712 and 786).
 *
 * A preview shows the channel what the person who posted the link may see, so
 * each is read as that member: a workspace's own item, live and visible to them,
 * its key, title, state, assignee, due date and project. None of an item in a private
 * project (8.4b), whoever posts it: a channel holds people who are not in it. None in
 * a channel Slack does not say is the organisation's own, nor in a direct message,
 * which it cannot say it of. Whoever has not linked an account gets Slack's own prompt,
 * alone. One attempt: a preview that comes late is worth less than none twice.
 */
import { dateFormattersFor } from '@inflect/ui/lib/format-date';

import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { parseKey } from '@/app-layer/domain/pm/work-item-key';
import { isOwnSlackChannel, sendSlackUnfurl } from '@/app-layer/integrations/providers/pm-chat/slack';
import { appLink } from '@/app-layer/notifications/app-link';
import { openProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ChatRepository } from '@/app-layer/repositories/pm/ChatRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import { AppError } from '@/lib/errors/types';
import { readWorkspaceLocale, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { logger } from '@/lib/observability/logger';
import { previewableItemLink, previewLinksOf } from '@/lib/pm/chat/item-links';
import { itemPreview, type PreviewFields } from '@/lib/pm/chat/slack/blocks';
import type { SharedLinks } from '@/lib/pm/chat/slack/events';
import { isPmSlackAvailable } from '@/lib/pm/chat/switch';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { chatWords, linkedAccountsUrl, markActed, stopWhereTokenGone } from './chat-actor';
import { getWorkItemRefs } from './work-item-refs';
import { itemsOutOfSight } from './work-item-shared';

/** The deployment's own origin, whose links are previewed; null without one, and then none is. */
export const previewOrigin = (): string | null => env.APP_URL ?? null;

export interface ChatPreviewJob {
    tenantId: string;
    tenantSlug: string;
    connectionId: string;
    slackUserId: string;
    channel: string;
    target: SharedLinks['target'];
    links: string[];
}

export type ChatPreviewOutcome = 'closed' | 'nothing' | 'prompted' | 'previewed' | 'failed';

/** The item each link names, as the member sees it: a moved item's old key too. One they do not see is left out, and one of a private project. */
async function itemsOf(ctx: RequestContext, links: readonly string[]): Promise<Map<string, string>> {
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const found = new Map<string, string>();
        for (const url of links) {
            const key = parseKey(previewableItemLink(url, previewOrigin())?.key ?? '');
            // guardrail-allow: n+1 — two small reads a link, at most PREVIEW_LINKS_MAX (5) a message.
            const project = key && (await ProjectRepository.projectIdForPrefix(db, ctx, key.prefix));
            if (!project) continue;
            const id = (await WorkItemRepository.findByNumber(db, ctx, v, project.projectId, key.number))?.id ?? (await WorkItemRepository.findAlias(db, ctx, project.projectId, key.number))?.workItemId;
            if (id) found.set(url, id);
        }
        const outside = await itemsOutOfSight(db, ctx, await openProjects(db, ctx.tenantId), [...found.values()]);
        return new Map([...found].filter(([, id]) => !outside.has(id)));
    });
}

/** What Slack shows of each item the caller sees: a preview's, and a rule's post's (A38e). */
export async function previewFieldsOf(ctx: RequestContext, slug: string, locale: Locale, itemIds: readonly string[]): Promise<Map<string, PreviewFields>> {
    const { refs } = await getWorkItemRefs(ctx, itemIds);
    const people = refs.flatMap((r) => (r.access === 'read' && r.assigneeId ? [r.assigneeId] : []));
    const names = await runInPmReadContext(ctx, (db) => PmMemberRepository.partiesOf(db, ctx, people));
    const fields = new Map<string, PreviewFields>();
    for (const ref of refs) {
        if (ref.access !== 'read') continue;
        fields.set(ref.id, {
            key: ref.key,
            title: ref.title,
            stateName: ref.stateName,
            assigneeName: ref.assigneeId ? (names.get(ref.assigneeId)?.name ?? null) : null,
            due: ref.dueDate ? dateFormattersFor(locale).formatDate(ref.dueDate) : null,
            projectKey: parseKey(ref.key)?.prefix ?? ref.key,
            url: appLink(`/t/${slug}/pm/work-items/${ref.key}`),
        });
    }
    return fields;
}

async function previewsOf(ctx: RequestContext, slug: string, t: WorkspaceTranslator, locale: Locale, links: readonly string[]): Promise<Record<string, Record<string, unknown>>> {
    const items = await itemsOf(ctx, links);
    const fields = await previewFieldsOf(ctx, slug, locale, [...items.values()]);
    return Object.fromEntries([...items].flatMap(([url, id]) => (fields.has(id) ? [[url, itemPreview(t, fields.get(id)!)]] : [])));
}

/** The member behind the link, when they may see work items now; a refusal is audited. */
async function readerOf(job: ChatPreviewJob, link: { id: string; userId: string }): Promise<RequestContext | null> {
    const member = await resolveMemberContext({ tenantId: job.tenantId, userId: link.userId, job: 'pm-chat-preview', discriminator: link.id });
    if (!member) return null;
    const ctx: RequestContext = { ...member, pmVia: { via: 'slack', chatConnectionId: job.connectionId, chatIdentityId: link.id } };
    try {
        await assertCanReadWorkItems(ctx);
        return ctx;
    } catch (err) {
        if (err instanceof AppError) return null;
        throw err;
    }
}

async function preview(job: ChatPreviewJob, token: string, link: { id: string; userId: string } | null, t: WorkspaceTranslator, locale: Locale): Promise<ChatPreviewOutcome> {
    if (!link) {
        await sendSlackUnfurl(token, job.target, { linkAt: linkedAccountsUrl(job.tenantSlug), words: t('preview.linkPrompt') });
        return 'prompted';
    }
    const ctx = await readerOf(job, link);
    if (!ctx || !(await isOwnSlackChannel(token, job.channel))) return 'nothing';
    const unfurls = await previewsOf(ctx, job.tenantSlug, t, locale, job.links);
    if (Object.keys(unfurls).length === 0) return 'nothing';
    await sendSlackUnfurl(token, job.target, { unfurls });
    await markActed(ctx, job.connectionId, link.id);
    return 'previewed';
}

/** The `pm-chat-preview` job: one message's links. */
export async function runChatPreview(job: ChatPreviewJob): Promise<ChatPreviewOutcome> {
    if (!isPmSlackAvailable()) return 'closed';
    const system = await buildTenantSystemJobContext({ tenantId: job.tenantId, tenantSlug: job.tenantSlug, job: 'pm-chat-preview', discriminator: job.connectionId });
    const asOf = new Date();
    const { token, link, locale } = await runInPmReadContext(system, async (db) => ({
        token: await ChatRepository.connectedTokenOf(db, system, job.connectionId),
        link: await ChatRepository.identityOfSlackUser(db, system, job.connectionId, job.slackUserId),
        locale: await readWorkspaceLocale(db, job.tenantId),
    }));
    if (!token) return 'nothing';
    try {
        return await preview(job, token, link, await chatWords(locale), locale);
    } catch (err) {
        await stopWhereTokenGone(err, { tenantId: job.tenantId, connectionId: job.connectionId, asOf });
        logger.warn('a slack preview failed', { component: 'pm-chat', tenantId: job.tenantId, connectionId: job.connectionId, error: err instanceof Error ? err.name : 'unknown' });
        return 'failed';
    }
}

/** The links of one message this workspace previews. */
export const linksToPreview = (shared: SharedLinks, tenantSlug: string): string[] => previewLinksOf(shared.urls, tenantSlug, previewOrigin());
