/**
 * Comments, watchers and links on the PM module's work items (Islestone
 * module A2c; Islestone's `work-item-collab.ts`, its 2.2 and 4.1g rules, same
 * licensor):
 *
 *   - every write first checks the item is live and visible, and refuses an
 *     archived project's item;
 *   - a comment's body is item text (a document, or a plain string converted
 *     by its lines), stored encrypted beside its projection; the author
 *     edits, the author or one who administers the module deletes (an
 *     administrator's delete of another person's comment is moderation,
 *     audited `COMMENT_MODERATED`); deletes are soft; a person's own comment
 *     mentions people (A12d, `./mention.ts`), each comment is listed with
 *     those it mentions, and a deleted one mentions nobody; the item's marked
 *     answer
 *     is neither edited nor deleted until the answer is cleared (A10c, 409
 *     `ANSWER_LOCKED`; the trigger `comment_answer_not_deleted` behind it);
 *   - watching and unwatching are mutations and are audited; watching another
 *     person takes `pm_work_items.edit`, oneself `pm_work_items.view`;
 *   - links are `WorkItemLink` rows: a URL, pull request or commit, or a page
 *     (A26a; Islestone's decision 353), which stores the page's id and shows its
 *     current title, or "No access", under the reader's own visibility;
 *   - a new comment that names an agent asks it (6.3d, `./delegate-ask.ts`), as
 *     one act: the item is handed to the agent, or the comment goes to the one at
 *     work, and a comment whose agent cannot be asked is not written. Only a
 *     signed-in person's own hand asks; an API key's, an email's, an import's, an
 *     agent's and a rule's comment, an edit, and every other text keep their words
 *     and leave the agent out;
 *   - an item's Activity merges its `WORK_ITEM_*` audit entries with its live
 *     comments, newest first, one keyset page over `(createdAt, id)`; the
 *     entries name changed fields, never a description or a comment's text;
 *     what a rule did names the rule (A35e), linked for a reader of rules.
 *
 * A comment's search vector is written, or removed, in the transaction that
 * writes or deletes its text (A11a). A comment takes the files sent while it was
 * written, and its delete takes them with it (A31b, `./attachment.ts`). A new
 * comment is an automation event (A35a).
 */
import { logEvent } from '@/app-layer/events/audit';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { mayReadAutomations } from '@/app-layer/policies/pm/automation';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { commentAffordances, commentDeleteBasis, isMarkedAnswer, mayEditComment } from '@/app-layer/policies/pm/comment';
import { mayRemoveCommentFile } from '@/app-layer/policies/pm/file';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanCommentOnWorkItems, assertCanEditWorkItems, assertCanReadWorkItems, mayCommentOnWorkItems, mayDelegateWorkItems, mayEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { FileRepository, onItem } from '@/app-layer/repositories/pm/FileRepository';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { ACTIVITY_ORDER, WorkItemActivityRepository } from '@/app-layer/repositories/pm/WorkItemActivityRepository';
import { COMMENT_ORDER, CommentRepository, WorkItemLinkRepository, WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { commentAsRead } from '@/lib/pm/comment-email/comment-text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { AskedAgent, WritingAgent } from '@/lib/pm/delegate/types';
import { agentIdsOf } from '@/lib/pm/mention-token';
import { clampLimit, computeKeysetPage, decodeCursor, InvalidCursorError } from '@/lib/pm/pagination';
import { isRefId } from '@/lib/pm/ref-id';
import type { ActivityAutomation, ActivityFirmWait } from '@/lib/pm/work-items/types';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';

import { commentAttachmentsInTx, takeCommentUploadsInTx } from './attachment';
import { draftedAnswersOf } from './answer-sources';
import { recordAutomationEvent } from './automation-events';
import { ringWatchers } from './bells';
import { askedAgentsOf, writingAgentsOf } from './comment-agents';
import { askAgentInTx, cleanPrompt, followAsk, type AgentAsked } from './delegate-ask';
import { answerShownInTx } from './field-set';
import { offeredIn } from './guest-offers';
import { itemTextFromInput, itemTextFromStored, NO_AGENTS, tokenAllowance, type AgentAllowance, type ItemText, type ItemTextInput } from './item-text';
import { recordMentionsInTx, writesAsPerson } from './mention';
import { loadReadablePage } from './page';
import { refuseForSeat } from './person-refusal';
import { refusePm } from './policy';
import { keyOf, loadVisibleItem, loadWritableItem } from './work-item-shared';

/** The link types a person adds here. `PAGE` takes a page's id (A26a). */
export const WORK_ITEM_LINK_TYPES = ['URL', 'PULL_REQUEST', 'COMMIT', 'PAGE'] as const;
export type WorkItemLinkType = (typeof WORK_ITEM_LINK_TYPES)[number];

// ─── Comments ─────────────────────────────────────────────────────────────

export async function listComments(ctx: RequestContext, workItemId: string, query: { limit?: number; cursor?: string } = {}) {
    await assertCanReadWorkItems(ctx, workItemId);
    const limit = clampLimit(query.limit);
    let cursor;
    try {
        cursor = query.cursor ? decodeCursor(query.cursor, COMMENT_ORDER) : undefined;
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.');
        throw err;
    }
    return runInPmReadContext(ctx, async (db) => {
        const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const rows = await CommentRepository.list(db, ctx, workItemId, { limit, cursor });
        const page = computeKeysetPage(rows, limit, COMMENT_ORDER);
        // Each comment carries what the reader may do with it (A3b), asked here
        // so the panel never restates the rule.
        const mayMark = page.items.length > 0 && mayEditWorkItems(ctx) && !item.project.archivedAt && (await answerShownInTx(db, ctx, item));
        const answer = { answerCommentId: item.answerCommentId, mayMark };
        // A guest whose level has been lowered since keeps what they wrote, and changes it no more (8.4g).
        const mayChange = !ctx.projectGuest || mayCommentOnWorkItems(await offeredIn(db, ctx, item.projectId));
        const mentions = await MentionRepository.listForComments(db, ctx, page.items.map((c) => c.id));
        const attachments = await commentAttachmentsInTx(db, ctx, onItem(item.id), page.items, (c) => mayRemoveCommentFile(ctx, c, item));
        const asked = await askedAgentsOf(db, ctx, page.items.map((c) => c.id));
        const wrote = await writingAgentsOf(db, ctx, page.items.map((c) => c.id));
        const drafted = await draftedAnswersOf(db, ctx, page.items.map((c) => c.id));
        return {
            ...page,
            items: page.items.map(({ bodyJson, ...c }) => {
                const mentioned = mentions.get(c.id) ?? [];
                return {
                    ...c,
                    body: itemTextFromStored(c.body, bodyJson, mentioned),
                    mentions: mentioned,
                    askedAgent: asked.get(c.id) ?? null,
                    byAgent: wrote.get(c.id) ?? null,
                    drafted: drafted.get(c.id) ?? null,
                    attachments: attachments.get(c.id) ?? [],
                    affordances: mayChange ? commentAffordances(ctx, c, answer) : { ...commentAffordances(ctx, c, answer), edit: false, delete: false },
                };
            }),
        };
    });
}

/** A comment's text as item text; one that holds nothing a reader would see is refused. */
function cleanBody(ctx: RequestContext, body: ItemTextInput, agents: AgentAllowance = NO_AGENTS): ItemText {
    const text = itemTextFromInput(body, { field: 'comment', mentions: tokenAllowance(writesAsPerson(ctx)), agents });
    if (!text) throw badRequest('A comment needs some text.', { reason: 'COMMENT_EMPTY' });
    return text;
}

/** Whether the caller's own hand writes a comment in the app, which alone may ask an agent (6.3d): no key, agent, job, email or approved proposal. */
const writesByHand = (ctx: RequestContext): boolean => isPersonContext(ctx) && ctx.pmVia === undefined && !isTenantSystemUserId(ctx.userId);

/** The agent a new comment asks, or null; refused where it names several, or its author may not hand work over. */
async function agentAskedBy(ctx: RequestContext, workItemId: string, text: ItemText): Promise<string | null> {
    const [agentId, another] = text.agentIds;
    if (agentId === undefined) return null;
    if (!mayDelegateWorkItems(ctx)) return refusePm(ctx, 'WorkItem', workItemId, 'PM_WORK_ITEMS_DELEGATE_REQUIRED', 'You may not hand work to agents. Take the agent out of your comment.');
    if (another !== undefined) throw badRequest('A comment asks one agent. Keep one and take the others out.', { reason: 'ONE_AGENT_A_COMMENT' });
    return agentId;
}

/**
 * Ask the agent a new comment names, in the comment's transaction, whose item the
 * caller has locked: it is told the comment as a person reads it, whom it
 * mentions by name. A member without a name is "someone": an agent is given no
 * address.
 */
async function askInCommentInTx(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, workItemId: string, commentId: string, agentId: string, text: ItemText): Promise<{ asked: AgentAsked; askedAgent: AskedAgent }> {
    const name = (await readModuleAgentNames(db, ctx, [agentId])).get(agentId) ?? null;
    const people = await PmMemberRepository.contactsOf(db, ctx, text.mentionIds);
    const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'modules.pm.emails.notice');
    const said = commentAsRead(text.document, {
        person: (id) => people.get(id)?.name ?? t('commented.unknownPerson'),
        agent: () => name ?? t('commented.unknownAgent'),
    });
    const asked = await askAgentInTx(db, ctx, v, workItemId, { agentId, text: cleanPrompt(said), invocation: 'MENTION', asUserId: ctx.userId, commentId });
    return { asked, askedAgent: { id: agentId, name, sessionId: asked.sessionId } };
}

/** What an import's comment brings (A39a; Islestone's decisions 729 and 735): its author, the matched member or the workspace's system user, and the source's time. */
export interface ImportedCommentOptions {
    importId: string;
    authorUserId: string;
    createdAt?: Date;
}

/**
 * An import's comment, in its chunk's transaction: the comment, its projection's
 * search vector and its audit entry, as {@link addComment} writes them. It
 * records no mention, no automation event and no bell (Islestone's decisions 129
 * and 734): a file's words are not their importer's.
 */
export async function addImportedCommentInTx(
    db: PrismaTx,
    ctx: RequestContext,
    item: { id: string; number: number; project: { keyPrefix: string } },
    text: Pick<ItemText, 'plainText' | 'json'>,
    imported: ImportedCommentOptions,
) {
    const row = await CommentRepository.create(db, ctx, item.id, { body: text.plainText, bodyJson: text.json }, { authorUserId: imported.authorUserId, createdAt: imported.createdAt });
    await SearchVectorRepository.replaceForSource(db, ctx, { workItemId: item.id, commentId: row.id }, text.plainText);
    await logEvent(db, ctx, {
        action: 'COMMENT_ADDED',
        entityType: 'PmComment',
        entityId: row.id,
        details: `Imported a comment on ${keyOf(item)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'created', via: 'import' },
        metadata: { workItemId: item.id, importId: imported.importId, authorUserId: imported.authorUserId },
    });
    return row;
}

/**
 * A person's new comment. `inTx` runs last in its transaction (A38a: an emailed
 * reply is settled with the comment it became, or neither is written).
 */
export async function addComment(
    ctx: RequestContext,
    workItemId: string,
    input: { body: ItemTextInput; uploadIds?: readonly string[] },
    { first, inTx }: { first?: (db: PrismaTx) => Promise<void>; inTx?: (db: PrismaTx, created: { id: string }) => Promise<void> } = {},
) {
    await assertCanCommentOnWorkItems(ctx, workItemId);
    // An agent is picked, never spelled: its token in a plain string stays text.
    const text = cleanBody(ctx, input.body, () => typeof input.body !== 'string' && writesByHand(ctx));
    const agentId = await agentAskedBy(ctx, workItemId, text);
    const { created, mentions, attachments, ask } = await runInPmContext(ctx, async (db) => {
        await first?.(db);
        const v = await visibleProjects(ctx, db);
        if (agentId) {
            // The item's row, as handing it over takes it: of two comments that ask, one follows the other.
            // A file's check holds the usage row before it needs the item, so a comment with files does too.
            if (input.uploadIds?.length) await FileRepository.lockUsage(db, ctx);
            await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        }
        const item = await loadWritableItem(db, ctx, v, workItemId);
        const row = await CommentRepository.create(db, ctx, workItemId, { body: text.plainText, bodyJson: text.json });
        await SearchVectorRepository.replaceForSource(db, ctx, { workItemId, commentId: row.id }, text.plainText);
        // Both before any audit entry: an agent that writes back locks its session, then the trail, and a file's check the usage row, then the trail.
        const ask = agentId ? await askInCommentInTx(db, ctx, v, workItemId, row.id, agentId, text) : null;
        const files = await takeCommentUploadsInTx(db, ctx, onItem(workItemId), row.id, input.uploadIds);
        await logEvent(db, ctx, {
            action: 'COMMENT_ADDED',
            entityType: 'PmComment',
            entityId: row.id,
            details: `Commented on ${keyOf(item)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'created' },
            metadata: { workItemId, ...(files > 0 ? { files } : {}), ...(ask ? { askedAgentId: ask.askedAgent.id, delegateSessionId: ask.askedAgent.sessionId } : {}) },
        });
        recordAutomationEvent(db, ctx, { event: 'COMMENT_ADDED', entityId: row.id, stableKey: row.id, data: { projectId: item.projectId, workItemId, authorUserId: ctx.userId } });
        const { recorded, mentioned } = await recordMentionsInTx(db, ctx, { workItemId, projectId: item.projectId, key: keyOf(item), commentId: row.id }, text.mentionIds);
        ringWatchers(db, ctx, workItemId, 'commented', watchPhrase('commented'), { eventId: row.id, skip: mentioned });
        const taken = files > 0 ? await commentAttachmentsInTx(db, ctx, onItem(item.id), [{ id: row.id, authorUserId: ctx.userId }], (c) => mayRemoveCommentFile(ctx, c, item)) : new Map();
        await inTx?.(db, { id: row.id });
        return { created: row, mentions: recorded, attachments: taken.get(row.id) ?? [], ask };
    });
    if (ask) await followAsk(ctx, ask.asked);
    const { bodyJson: _stored, ...shown } = created;
    void _stored;
    return { ...shown, body: text.document, mentions, askedAgent: ask?.askedAgent ?? null, attachments };
}

/** The author's edit. It asks no agent (6.3d): the one the comment asked stays in the text where the edit keeps it, and any other is left out. */
export async function editComment(ctx: RequestContext, workItemId: string, commentId: string, input: { body: ItemTextInput }) {
    await assertCanCommentOnWorkItems(ctx, workItemId);
    // Refused before anything is locked; which agent it may name is read with the comment.
    const sent = cleanBody(ctx, input.body, () => true);
    const { text, mentions, askedAgent } = await runInPmContext(ctx, async (db) => {
        // The item's row first, as marking takes it: an edit and a mark of the
        // same comment follow each other.
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const comment = await CommentRepository.get(db, ctx, workItemId, commentId);
        if (!comment) throw notFound('Comment not found');
        if (!mayEditComment(ctx, comment)) await refusePm(ctx, 'PmComment', commentId, 'COMMENT_EDIT_AUTHOR_ONLY', "Only the comment's author can edit it.");
        // State, not authority: refused, not audited (Islestone's decision 113).
        if (isMarkedAnswer(comment, item)) throw new ConflictError("This comment is the work item's answer. Clear the answer first, then edit it.", { reason: 'ANSWER_LOCKED' });
        const askedAgent = (await askedAgentsOf(db, ctx, [commentId])).get(commentId) ?? null;
        const text = sent.agentIds.length === 0 ? sent : cleanBody(ctx, input.body, (id) => id === askedAgent?.id);
        await CommentRepository.edit(db, ctx, workItemId, commentId, { body: text.plainText, bodyJson: text.json });
        await SearchVectorRepository.replaceForSource(db, ctx, { workItemId, commentId }, text.plainText);
        await logEvent(db, ctx, {
            action: 'COMMENT_EDITED',
            entityType: 'PmComment',
            entityId: commentId,
            details: 'Edited a comment',
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'updated', changedFields: ['body'] },
            metadata: { workItemId },
        });
        const { recorded } = await recordMentionsInTx(db, ctx, { workItemId, projectId: item.projectId, key: keyOf(item), commentId }, text.mentionIds);
        return { text, mentions: recorded, askedAgent };
    });
    return { id: commentId, edited: true, body: text.document, mentions, askedAgent };
}

export async function deleteComment(ctx: RequestContext, workItemId: string, commentId: string) {
    await assertCanCommentOnWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const comment = await CommentRepository.get(db, ctx, workItemId, commentId);
        if (!comment) throw notFound('Comment not found');
        const basis = commentDeleteBasis(ctx, comment);
        if (!basis) {
            await refusePm(ctx, 'PmComment', commentId, 'COMMENT_DELETE_AUTHOR_OR_ADMIN', "Only the comment's author or one who administers projects can delete it.");
        }
        if (isMarkedAnswer(comment, item)) throw new ConflictError("This comment is the work item's answer. Clear the answer first, then delete it.", { reason: 'ANSWER_LOCKED' });
        await CommentRepository.softDelete(db, ctx, workItemId, commentId);
        await SearchVectorRepository.removeForSource(db, ctx, { workItemId, commentId });
        await MentionRepository.removeForComment(db, ctx, workItemId, commentId);
        // Its files go with it (A31b), as one deletion; the nightly purge deletes them later.
        await FileRepository.softDeleteAttachments(db, ctx, onItem(workItemId), { commentIds: [commentId] }, new Date());
        await AttachmentSearchVectorRepository.removeForComments(db, ctx, { workItemId }, [commentId]);
        // An administrator removing someone else's comment is moderation, and the trail says so.
        const moderation = basis === 'moderation';
        await logEvent(db, ctx, {
            action: moderation ? 'COMMENT_MODERATED' : 'COMMENT_DELETED',
            entityType: 'PmComment',
            entityId: commentId,
            details: moderation ? "Deleted another member's comment (moderation)" : 'Deleted a comment',
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'deleted', summary: moderation ? 'moderation' : 'author' },
            metadata: { workItemId, basis, authorUserId: comment.authorUserId },
        });
        return { deleted: true, basis };
    });
}

// ─── Watchers ─────────────────────────────────────────────────────────────

export async function listWatchers(ctx: RequestContext, workItemId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        return WorkItemWatcherRepository.list(db, ctx, workItemId);
    });
}

async function changeWatcher(ctx: RequestContext, workItemId: string, userId: string, add: boolean) {
    const self = userId === ctx.userId;
    return runInPmContext(ctx, async (db) => {
        // Adding: the item, then the person's membership FOR KEY SHARE, in a
        // member's removal's own order (its items, then the membership).
        if (add) await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        if (add) {
            const active = await PmMemberRepository.lockActiveUserIds(db, ctx, item.projectId, [userId]);
            if (!active.has(userId)) await refuseForSeat(db, ctx, [userId], { reason: 'NOT_A_MEMBER' });
            if (!active.has(userId)) throw badRequest('A watcher must be an active member who can see this project.', { reason: 'NOT_A_MEMBER' });
            await WorkItemWatcherRepository.add(db, ctx, workItemId, userId);
        } else {
            await WorkItemWatcherRepository.remove(db, ctx, workItemId, userId);
        }
        await logEvent(db, ctx, {
            action: add ? 'WORK_ITEM_WATCHER_ADDED' : 'WORK_ITEM_WATCHER_REMOVED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `${add ? 'Watching' : 'Stopped watching'} ${keyOf(item)}`,
            detailsJson: {
                category: 'relationship',
                operation: add ? 'linked' : 'unlinked',
                sourceEntity: 'WorkItem',
                sourceId: workItemId,
                targetEntity: 'TenantMembership',
                targetId: userId,
                relation: 'watcher',
            },
            metadata: { watcherUserId: userId, self },
        });
        return { watching: add, userId };
    });
}

/** The caller watches the item (`pm_work_items.view`). */
export async function watchWorkItem(ctx: RequestContext, workItemId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return changeWatcher(ctx, workItemId, ctx.userId, true);
}

/** The caller stops watching the item (`pm_work_items.view`). */
export async function unwatchWorkItem(ctx: RequestContext, workItemId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return changeWatcher(ctx, workItemId, ctx.userId, false);
}

/** Add another member as a watcher (`pm_work_items.edit`). */
export async function addWatcher(ctx: RequestContext, workItemId: string, userId: string) {
    if (userId === ctx.userId) return watchWorkItem(ctx, workItemId);
    await assertCanEditWorkItems(ctx, workItemId);
    return changeWatcher(ctx, workItemId, userId, true);
}

/** Remove another member as a watcher (`pm_work_items.edit`). */
export async function removeWatcher(ctx: RequestContext, workItemId: string, userId: string) {
    if (userId === ctx.userId) return unwatchWorkItem(ctx, workItemId);
    await assertCanEditWorkItems(ctx, workItemId);
    return changeWatcher(ctx, workItemId, userId, false);
}

// ─── Links ────────────────────────────────────────────────────────────────

/** An item's links. A page link carries the page's current title and `access`: `none`, with no title, for a page the caller may not read. */
export async function listWorkItemLinks(ctx: RequestContext, workItemId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadVisibleItem(db, ctx, v, workItemId);
        const links = await WorkItemLinkRepository.listByWorkItem(db, ctx, workItemId);
        const pageIds = mayReadPages(ctx) ? links.filter((l) => l.type === 'PAGE').map((l) => l.location) : [];
        const titles = new Map((await PageRepository.refsByIds(db, ctx, v, pageIds)).map((p) => [p.id, p.title]));
        return links.map((l) => {
            if (l.type !== 'PAGE') return l;
            const title = titles.get(l.location);
            return title === undefined ? { ...l, title: null, access: 'none' as const } : { ...l, title, access: 'read' as const };
        });
    });
}

/**
 * "Link a page" (A26a): the caller must read the page, or it is a 404 as if
 * absent. No title is stored, and a page linked twice is one link.
 */
async function addPageLink(ctx: RequestContext, workItemId: string, pageId: string) {
    if (!isRefId(pageId)) throw badRequest('A page link names a page.', { reason: 'PAGE_ID' });
    if (!mayReadPages(ctx)) throw notFound('Page not found', { reason: 'PAGE_NOT_FOUND' });
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadWritableItem(db, ctx, v, workItemId);
        const { page } = await loadReadablePage(db, ctx, v, pageId);
        const existing = await WorkItemLinkRepository.pageLink(db, ctx, workItemId, page.id);
        const link = existing ?? (await WorkItemLinkRepository.link(db, ctx, workItemId, { type: 'PAGE', location: page.id, title: null }));
        if (!existing) await logLinked(db, ctx, { id: item.id, key: keyOf(item) }, link, { pageId: page.id });
        return { ...link, title: page.title, access: 'read' as const };
    });
}

const LINK_NOUNS: Readonly<Record<WorkItemLinkType, string>> = { URL: 'a URL', PULL_REQUEST: 'a PULL_REQUEST', COMMIT: 'a COMMIT', PAGE: 'a page' };

async function logLinked(db: PrismaTx, ctx: RequestContext, item: { id: string; key: string }, link: { id: string; type: string }, metadata?: Record<string, unknown>): Promise<void> {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_LINKED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Linked ${item.key} to ${LINK_NOUNS[link.type as WorkItemLinkType]}`,
        detailsJson: {
            category: 'relationship',
            operation: 'linked',
            sourceEntity: 'WorkItem',
            sourceId: item.id,
            targetEntity: 'WorkItemLink',
            targetId: link.id,
            relation: link.type,
        },
        ...(metadata ? { metadata } : {}),
    });
}

/** A URL link on an item its caller made in this transaction (A38c: the Slack message an item came from), as `addWorkItemLink` records one. The caller asked `pm_work_items.edit`. */
export async function linkNewItemInTx(db: PrismaTx, ctx: RequestContext, item: { id: string; key: string }, url: string): Promise<void> {
    await logLinked(db, ctx, item, await WorkItemLinkRepository.link(db, ctx, item.id, { type: 'URL', location: sanitizeUrlText(url), title: null }));
}

export async function addWorkItemLink(ctx: RequestContext, workItemId: string, input: { type: WorkItemLinkType; location: string; title?: string | null }) {
    await assertCanEditWorkItems(ctx, workItemId);
    if (!(WORK_ITEM_LINK_TYPES as readonly string[]).includes(input.type)) throw badRequest('Unknown link type.', { reason: 'LINK_TYPE' });
    if (input.type === 'PAGE') return addPageLink(ctx, workItemId, input.location.trim());
    // A URL is percent-encoded rather than run through `sanitizePlainText`,
    // which would decode `&region=` into `®ion=`.
    const location = sanitizeUrlText(input.location);
    if (!/^https?:\/\//i.test(location)) throw badRequest('A link is an http or https URL.', { reason: 'LINK_NOT_HTTP' });
    const title = input.title ? sanitizePlainText(input.title).trim() || null : null;
    return runInPmContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const link = await WorkItemLinkRepository.link(db, ctx, workItemId, { type: input.type, location, title });
        await logLinked(db, ctx, { id: item.id, key: keyOf(item) }, link);
        return link;
    });
}

export async function removeWorkItemLink(ctx: RequestContext, workItemId: string, linkId: string) {
    await assertCanEditWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const removed = await WorkItemLinkRepository.unlink(db, ctx, workItemId, linkId);
        if (!removed) throw notFound('Link not found');
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_UNLINKED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Removed a link from ${keyOf(item)}`,
            detailsJson: {
                category: 'relationship',
                operation: 'unlinked',
                sourceEntity: 'WorkItem',
                sourceId: workItemId,
                targetEntity: 'WorkItemLink',
                targetId: linkId,
                relation: removed.type,
            },
        });
        return { deleted: true };
    });
}

// ─── Activity ─────────────────────────────────────────────────────────────

/** The rule an automation's audit entry names (`withAutomationStamp`), or null. */
function ruleOfStamp(metadata: unknown): string | null {
    const stamp = (metadata ?? {}) as { via?: unknown; ruleId?: unknown };
    return stamp.via === 'automation' && typeof stamp.ruleId === 'string' ? stamp.ruleId : null;
}

/**
 * The rule behind each entry a rule wrote (Islestone's 5.1b), by the entry's id:
 * a change's own stamp, a comment's from the trail. Two reads, and only for a
 * page that holds such an entry. A rule of a project the reader does not see, where
 * the item was once, has no name here (8.4b); a guest is told no rule (8.4f).
 */
async function automationsBehind(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    entries: ReadonlyArray<{ kind: 'change' | 'comment'; id: string; actorUserId: string | null; metadataJson?: unknown }>,
): Promise<Map<string, ActivityAutomation>> {
    if (ctx.projectGuest) return new Map();
    const ruleOf = new Map<string, string>();
    const note = (id: string, metadata: unknown) => {
        const ruleId = ruleOfStamp(metadata);
        if (ruleId) ruleOf.set(id, ruleId);
    };
    for (const e of entries) if (e.kind === 'change') note(e.id, e.metadataJson);
    const bySystem = entries.filter((e) => e.kind === 'comment' && isTenantSystemUserId(e.actorUserId)).map((e) => e.id);
    for (const row of await WorkItemActivityRepository.commentAdditions(db, ctx, bySystem)) note(row.entityId, row.metadataJson);
    if (ruleOf.size === 0) return new Map();
    const names = await AutomationRuleRepository.namesByIds(db, ctx, v, [...new Set(ruleOf.values())]);
    const linkable = mayReadAutomations(ctx);
    return new Map([...ruleOf].map(([id, ruleId]) => [id, { ruleId, name: names.get(ruleId) ?? null, linkable: linkable && names.has(ruleId) }]));
}

/** Of what an entry says it changed, what a guest reads (8.4f): between which states. The rest names what is closed to them, or a project they are not in. */
function detailsForGuest(details: unknown): Record<string, string> {
    const said = (details ?? {}) as Record<string, unknown>;
    return Object.fromEntries(['fromStateId', 'toStateId'].flatMap((k) => (typeof said[k] === 'string' ? [[k, said[k]]] : [])));
}

/** The agent an audit entry says made the change by itself (6.3e), or null. */
function agentOfStamp(metadata: unknown): string | null {
    const stamp = (metadata ?? {}) as { via?: unknown; agentId?: unknown };
    return stamp.via === 'agent-automatic' && typeof stamp.agentId === 'string' ? stamp.agentId : null;
}

/** The agent behind each entry one wrote with nobody approving it (6.3e), by the entry's id: a change's own stamp, a comment's own row. */
async function agentsBehind(
    db: PrismaTx,
    ctx: RequestContext,
    entries: ReadonlyArray<{ kind: 'change' | 'comment'; id: string; metadataJson?: unknown }>,
): Promise<Map<string, WritingAgent>> {
    const wrote = await writingAgentsOf(db, ctx, entries.flatMap((e) => (e.kind === 'comment' ? [e.id] : [])));
    const changed = entries.flatMap((e): Array<[string, string]> => {
        const agentId = e.kind === 'change' ? agentOfStamp(e.metadataJson) : null;
        return agentId ? [[e.id, agentId]] : [];
    });
    const names = await readModuleAgentNames(db, ctx, changed.map(([, agentId]) => agentId));
    return new Map([...wrote, ...changed.map(([id, agentId]): [string, WritingAgent] => [id, { id: agentId, name: names.get(agentId) ?? null }])]);
}

/**
 * What an entry says about waiting on a firm (8.4h), by the entry's id: the log holds the
 * firms' ids, and their names are read here. Not for a guest, who would be told of firms
 * that nobody they see is from.
 */
async function firmWaitsOf(db: PrismaTx, ctx: RequestContext, entries: ReadonlyArray<{ kind: 'change' | 'comment'; id: string; metadataJson?: unknown }>): Promise<Map<string, ActivityFirmWait>> {
    if (ctx.projectGuest) return new Map();
    const id = (v: unknown) => (typeof v === 'string' ? v : null);
    const waits = entries.flatMap((e) => {
        const meta = e.kind === 'change' && typeof e.metadataJson === 'object' && e.metadataJson !== null ? (e.metadataJson as Record<string, unknown>) : {};
        const [from, to] = [id(meta.fromFirmId), id(meta.toFirmId)];
        return from || to ? [{ id: e.id, from, to, toPerson: id(meta.toUserId) !== null }] : [];
    });
    const names = await FirmRepository.namesOf(db, ctx, waits.flatMap((w) => [w.from, w.to].filter((f) => f !== null)));
    const nameOf = (firmId: string | null) => (firmId === null ? null : (names.get(firmId) ?? null));
    return new Map(waits.map((w) => [w.id, { from: nameOf(w.from), to: nameOf(w.to), toPerson: w.toPerson }]));
}

/**
 * An item's Activity: its audit entries and its live comments, merged newest
 * first, one keyset page over `(createdAt, id)`. The item is checked first,
 * so an unknown, deleted or invisible id is a 404 rather than an empty list.
 */
export async function getWorkItemActivity(ctx: RequestContext, workItemId: string, query: { limit?: number; cursor?: string } = {}) {
    await assertCanReadWorkItems(ctx, workItemId);
    const limit = clampLimit(query.limit);
    let cursor;
    try {
        cursor = query.cursor ? decodeCursor(query.cursor, ACTIVITY_ORDER) : undefined;
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.');
        throw err;
    }
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadVisibleItem(db, ctx, v, workItemId);
        const [changes, comments] = await Promise.all([
            WorkItemActivityRepository.listForWorkItem(db, ctx, workItemId, { limit, cursor }),
            CommentRepository.list(db, ctx, workItemId, { limit, cursor }),
        ]);
        const merged = [
            ...changes.map((c) => ({ kind: 'change' as const, id: c.id, createdAt: c.createdAt, actorUserId: c.userId, action: c.action, detailsJson: c.detailsJson, metadataJson: c.metadataJson })),
            ...comments.map((c) => ({
                kind: 'comment' as const,
                id: c.id,
                createdAt: c.createdAt,
                actorUserId: c.authorUserId,
                comment: { id: c.id, body: itemTextFromStored(c.body, c.bodyJson), editedAt: c.editedAt },
            })),
        ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
        const page = computeKeysetPage(merged, limit, ACTIVITY_ORDER);
        const automations = await automationsBehind(db, ctx, v, page.items);
        const agents = await agentsBehind(db, ctx, page.items);
        const firmWaits = await firmWaitsOf(db, ctx, page.items);
        // An agent has no name but the server's; read only where a comment on the page names one.
        const asked = await askedAgentsOf(db, ctx, page.items.flatMap((e) => (e.kind === 'comment' && agentIdsOf(e.comment.body).length > 0 ? [e.id] : [])));
        // An answer an agent drafted says so here too, as it does among the comments (7.8a).
        const drafted = await draftedAnswersOf(db, ctx, page.items.flatMap((e) => (e.kind === 'comment' ? [e.id] : [])));
        return {
            ...page,
            items: page.items.map((e) => {
                const automation = automations.get(e.id);
                const byAgent = agents.get(e.id);
                const firmWait = firmWaits.get(e.id);
                const named = { ...(automation ? { automation } : {}), ...(byAgent ? { byAgent } : {}), ...(firmWait ? { firmWait } : {}) };
                if (e.kind === 'comment') return { ...e, comment: { ...e.comment, askedAgent: asked.get(e.id) ?? null, drafted: drafted.get(e.id) ?? null }, ...named };
                const { metadataJson: _stamp, ...shown } = e; // The stamp stays here: the answer carries the rule it names.
                void _stamp;
                return { ...shown, ...(ctx.projectGuest ? { detailsJson: detailsForGuest(e.detailsJson) } : {}), ...named };
            }),
        };
    });
}
