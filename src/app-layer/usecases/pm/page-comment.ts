/**
 * Comments on the PM module's pages (Islestone module A26b; Islestone's
 * `src/app-layer/usecases/page-comment.ts`, sub-phase 4.1d, same licensor; its
 * owner decisions 53, 129, 130, 355, 356 and 364, ADR 0015 §7).
 *
 *   - A page comment is a `PmComment` row whose parent is a page. A root may
 *     be anchored to a text range (two Yjs relative positions the browser reads
 *     against the live document; the anchored text is never stored) and
 *     resolved or reopened; a reply answers a root, one level deep.
 *   - The text is item text, as an item's comment: `itemTextFromInput` takes a
 *     document or a plain string, sanitises it, and gives the document and its
 *     plain-text projection, stored together, both encrypted.
 *   - Reading takes `pm_pages.view`; adding, replying, resolving and reopening
 *     take `pm_pages.comment` (commenting writes nothing to the page). An
 *     archived project's pages take no comment write (409 `PROJECT_ARCHIVED`).
 *     An edit is its author's alone; a delete its author's, or one who
 *     administers the module's, audited `COMMENT_MODERATED`
 *     (`policies/pm/comment.ts`). Deleting a root deletes its replies.
 *   - Mentions are the item comments' rules for a page (decision 129): a
 *     person's own write records whom its text names among those who may read
 *     the page; an edit adds and removes. The newly mentioned and the
 *     commenter watch the page (decision 364).
 *   - After the commit the newly mentioned hear that, and the page's other
 *     watchers that somebody commented: never the author, never the text.
 *   - Audited with ids, never text: `PAGE_COMMENT_ADDED`, `_EDITED`,
 *     `_DELETED` (or `COMMENT_MODERATED`), `_RESOLVED`, `_REOPENED`.
 *
 *   - A comment takes the files its author sent while writing it, in its own
 *     transaction, all of them or none; its delete takes them with it (A32a,
 *     `./attachment.ts`).
 *
 * A new comment is an automation event (A35a).
 */
import { logEvent } from '@/app-layer/events/audit';
import { commentDeleteBasis, mayEditComment } from '@/app-layer/policies/pm/comment';
import { mayRemovePageCommentFile } from '@/app-layer/policies/pm/file';
import { assertCanCommentOnPages, assertCanReadPages, mayCommentOnPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { FileRepository, onPage } from '@/app-layer/repositories/pm/FileRepository';
import { MentionRepository } from '@/app-layer/repositories/pm/MentionRepository';
import { PAGE_COMMENTS_MAX, PageCommentRepository } from '@/app-layer/repositories/pm/PageCommentRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { PageWatcherRepository } from '@/app-layer/repositories/pm/PageWatcherRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { AttachmentData } from '@/lib/pm/files/attachments';
import type { CommentAnchor, PageCommentData, PageCommentsData } from '@/lib/pm/pages/comments';
import type { PageKindValue } from '@/lib/pm/pages/types';

import { commentAttachmentsInTx, takeCommentUploadsInTx } from './attachment';
import { auditWords } from './audit-words';
import { recordPageEvent } from './automation-events';
import { ringPageCommented, ringPageMentioned } from './bells';
import { itemTextFromInput, itemTextFromStored, tokenAllowance, type ItemText, type ItemTextInput } from './item-text';
import { planMentionChange, writesAsPerson } from './mention';
import { offeredIn } from './guest-offers';
import { loadReadablePage, logPageWatch } from './page';
import type { PageRef } from './page-mention';
import { refusePm } from './policy';

/** A root holds at most this many live replies; one more is refused (a delete reads them all). */
export const PAGE_COMMENT_REPLIES_MAX = 200;

type CommentRow = NonNullable<Awaited<ReturnType<typeof PageCommentRepository.get>>>;

function toDto(ctx: RequestContext, row: CommentRow, mentions: readonly string[], attachments: AttachmentData[] = [], mayChange = true): PageCommentData {
    return {
        id: row.id,
        pageId: row.pageId ?? '',
        parentCommentId: row.parentCommentId,
        authorUserId: row.authorUserId,
        body: itemTextFromStored(row.body, row.bodyJson, mentions),
        mentions: [...mentions].sort(),
        anchor: row.anchorFrom && row.anchorTo ? { from: row.anchorFrom, to: row.anchorTo } : null,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        resolvedByUserId: row.resolvedByUserId,
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        attachments,
        affordances: { edit: mayChange && mayEditComment(ctx, row), deleteBasis: mayChange ? commentDeleteBasis(ctx, row) : null },
    };
}

/** A comment's text as item text; one that holds nothing a reader would see is refused. */
function cleanBody(ctx: RequestContext, body: ItemTextInput): ItemText {
    const text = itemTextFromInput(body, { field: 'comment', mentions: tokenAllowance(writesAsPerson(ctx)) });
    if (!text) throw badRequest('A comment needs some text.', { reason: 'COMMENT_EMPTY' });
    return text;
}

function commentNotFound(): never {
    throw notFound('Comment not found', { reason: 'COMMENT_NOT_FOUND' });
}

/** The page, readable and writable for a comment: a deleted or invisible one is a 404, an archived project's a 409. */
async function loadCommentablePage(db: PrismaTx, ctx: RequestContext, pageId: string): Promise<PageRef & { kind: PageKindValue }> {
    const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
    if (scope.kind === 'project' && scope.archived) {
        throw new ConflictError('The project is archived. Unarchive it to comment on its pages.', { reason: 'PROJECT_ARCHIVED' });
    }
    return { id: page.id, projectId: page.projectId, title: page.title, kind: page.kind };
}

/** The files of these comments, by comment, and which of them the caller may remove. */
const filesOf = (db: PrismaTx, ctx: RequestContext, pageId: string, comments: ReadonlyArray<Pick<CommentRow, 'id' | 'authorUserId'>>, archived = false) =>
    commentAttachmentsInTx(db, ctx, onPage(pageId), comments, (c) => mayRemovePageCommentFile(ctx, c, { archived }));

const people = (n: number): string => (n === 1 ? 'a person' : `${n} people`);

/**
 * Bring one page comment's `Mention` rows to what its text names, as the
 * author's own write (decision 129), and make the newly mentioned, and the
 * author of a new comment, watch the page (decision 364). The memberships are
 * read FOR KEY SHARE before any row names them. Answers everybody the comment
 * mentions now, and the newly mentioned but the author.
 */
async function recordCommentPeopleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    page: PageRef,
    commentId: string,
    named: readonly string[],
    { authorWatches }: { authorWatches: boolean },
): Promise<{ recorded: string[]; mentioned: string[] }> {
    const recorded = (await MentionRepository.listForComments(db, ctx, [commentId])).get(commentId) ?? [];
    if (!writesAsPerson(ctx)) return { recorded, mentioned: [] };
    const present = await PmMemberRepository.pageReadersAmong(db, ctx, page.projectId, [...named.filter((id) => !recorded.includes(id)), ...(authorWatches ? [ctx.userId] : [])], true);
    const change = planMentionChange(recorded, named, present);
    if (change.remove.length > 0) {
        await MentionRepository.removeForPageComments(db, ctx, page.id, [commentId], change.remove);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_MENTIONS_REMOVED',
            entityType: 'Page',
            entityId: page.id,
            details: `Removed the mention of ${people(change.remove.length)} from a comment on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'deleted', summary: 'page comment' },
            metadata: { commentId, mentionedUserIds: change.remove },
        });
    }
    if (change.add.length > 0) {
        await MentionRepository.addForPage(db, ctx, page.id, change.add, commentId);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_MENTIONED',
            entityType: 'Page',
            entityId: page.id,
            details: `Mentioned ${people(change.add.length)} in a comment on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Mention', operation: 'created', summary: 'page comment' },
            metadata: { commentId, mentionedUserIds: change.add },
        });
    }
    const mentioned = change.add.filter((id) => id !== ctx.userId);
    const watchers = [...(authorWatches && present.has(ctx.userId) ? [ctx.userId] : []), ...mentioned];
    for (const userId of await PageWatcherRepository.addMany(db, ctx, page.id, watchers)) {
        // guardrail-allow: n+1 — one audit entry per new watcher (at most MAX_MENTIONS_PER_TEXT and the author), as a watch writes.
        await logPageWatch(db, ctx, page, userId, { watching: true, reason: userId === ctx.userId ? 'commented' : 'mentioned' });
    }
    const gone = new Set(change.remove);
    return { recorded: [...recorded.filter((id) => !gone.has(id)), ...change.add], mentioned };
}

// ─── Reads ──────────────────────────────────────────────────────────────

/** A page's live comments, oldest first, with their recorded mentions and what the caller may do. */
export async function listPageComments(ctx: RequestContext, pageId: string): Promise<PageCommentsData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
        const rows = await PageCommentRepository.listForPage(db, ctx, page.id, PAGE_COMMENTS_MAX + 1);
        const shown = rows.slice(0, PAGE_COMMENTS_MAX);
        const mentions = await MentionRepository.listForComments(db, ctx, shown.map((r) => r.id));
        const archived = scope.kind === 'project' && scope.archived;
        const files = await filesOf(db, ctx, page.id, shown, archived);
        // A guest whose level has been lowered since keeps what they wrote, and changes it no more (8.4g).
        const mayComment = mayCommentOnPages(page.projectId ? await offeredIn(db, ctx, page.projectId) : ctx);
        const mayChange = mayComment || !ctx.projectGuest;
        return {
            comments: shown.map((r) => toDto(ctx, r, mentions.get(r.id) ?? [], files.get(r.id), mayChange)),
            truncated: rows.length > PAGE_COMMENTS_MAX,
            mayComment: !archived && mayComment,
        };
    });
}

// ─── Writes ─────────────────────────────────────────────────────────────

export interface AddPageCommentInput {
    body: ItemTextInput;
    /** The root this replies to; absent or null: a root of its own. */
    parentCommentId?: string | null;
    /** The text range a root is on; absent or null: the whole page. A reply takes none. */
    anchor?: CommentAnchor | null;
    /** The author's own finished uploads for this comment (A32a). */
    uploadIds?: readonly string[];
}

/** The root a reply answers, locked: its delete takes its replies, so the two meet in order. */
async function lockRootFor(db: PrismaTx, ctx: RequestContext, page: PageRef, parentCommentId: string): Promise<void> {
    const root = await PageCommentRepository.lock(db, ctx, page.id, parentCommentId);
    if (!root) commentNotFound();
    if (root.parentCommentId !== null) throw badRequest('Reply to the conversation, not to a reply.', { reason: 'REPLY_TO_REPLY' });
    const replies = await PageCommentRepository.liveReplyIds(db, ctx, page.id, root.id, PAGE_COMMENT_REPLIES_MAX);
    if (replies.length >= PAGE_COMMENT_REPLIES_MAX) {
        throw new ConflictError(`A conversation holds at most ${PAGE_COMMENT_REPLIES_MAX} replies.`, { reason: 'REPLIES_FULL' });
    }
}

/** Add a comment or a reply to a page. */
export async function addPageComment(ctx: RequestContext, pageId: string, input: AddPageCommentInput): Promise<PageCommentData> {
    await assertCanCommentOnPages(ctx, pageId);
    const text = cleanBody(ctx, input.body);
    const parentCommentId = input.parentCommentId ?? null;
    return runInPmContext(ctx, async (db) => {
        const page = await loadCommentablePage(db, ctx, pageId);
        if (parentCommentId) await lockRootFor(db, ctx, page, parentCommentId);
        const anchor = parentCommentId ? null : (input.anchor ?? null);
        // An anchor is a place in a text page's document (A29a).
        if (anchor && page.kind !== 'TEXT') throw badRequest('A comment on a canvas is on the whole canvas.', { reason: 'ANCHOR_NOT_TEXT' });
        const row = await PageCommentRepository.create(db, ctx, { pageId: page.id, parentCommentId, body: text.plainText, bodyJson: text.json, anchor });
        // Its search vector, in the comment's transaction (A11d).
        await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId: page.id, commentId: row.id }, text.plainText);
        // Before the audit entry: a file's check locks the usage row, then the trail, and so does this.
        const taken = await takeCommentUploadsInTx(db, ctx, onPage(page.id), row.id, input.uploadIds);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_COMMENT_ADDED',
            entityType: 'PmComment',
            entityId: row.id,
            details: parentCommentId ? `Replied to a comment on the page ${say(page.title)}` : `Commented on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'created', summary: parentCommentId ? 'page reply' : 'page comment' },
            metadata: { pageId: page.id, parentCommentId, anchored: anchor !== null, ...(taken > 0 ? { files: taken } : {}) },
        });
        recordPageEvent(db, ctx, 'PAGE_COMMENT_ADDED', page, `${row.id}:added`, { commentId: row.id, authorUserId: ctx.userId });
        const { recorded, mentioned } = await recordCommentPeopleInTx(db, ctx, page, row.id, text.mentionIds, { authorWatches: true });
        ringPageMentioned(db, ctx, page.id, mentioned, row.id);
        ringPageCommented(db, ctx, page.id, { id: row.id, reply: parentCommentId !== null }, mentioned);
        return toDto(ctx, row, recorded, taken > 0 ? (await filesOf(db, ctx, page.id, [row])).get(row.id) : []);
    });
}

/** Change a comment's text: its author only. It rings only the people it newly mentions. */
export async function editPageComment(ctx: RequestContext, pageId: string, commentId: string, input: { body: ItemTextInput }): Promise<PageCommentData> {
    await assertCanCommentOnPages(ctx, pageId);
    const text = cleanBody(ctx, input.body);
    return runInPmContext(ctx, async (db) => {
        const page = await loadCommentablePage(db, ctx, pageId);
        const locked = await PageCommentRepository.lock(db, ctx, page.id, commentId);
        if (!locked) commentNotFound();
        if (!mayEditComment(ctx, locked)) await refusePm(ctx, 'PmComment', commentId, 'COMMENT_EDIT_AUTHOR_ONLY', "Only the comment's author can edit it.");
        await PageCommentRepository.edit(db, ctx, page.id, commentId, { body: text.plainText, bodyJson: text.json });
        await PageSearchVectorRepository.replaceForSource(db, ctx, { pageId: page.id, commentId }, text.plainText);
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: 'PAGE_COMMENT_EDITED',
            entityType: 'PmComment',
            entityId: commentId,
            details: `Edited a comment on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'updated', changedFields: ['body'] },
            metadata: { pageId: page.id },
        });
        const { recorded, mentioned } = await recordCommentPeopleInTx(db, ctx, page, commentId, text.mentionIds, { authorWatches: false });
        ringPageMentioned(db, ctx, page.id, mentioned, commentId);
        const row = (await PageCommentRepository.get(db, ctx, page.id, commentId)) ?? commentNotFound();
        return toDto(ctx, row, recorded, (await filesOf(db, ctx, page.id, [row])).get(row.id));
    });
}

/**
 * Delete a comment: its author, or one who administers the module, moderating.
 * A root takes its replies with it, in this transaction; a deleted comment
 * mentions nobody (its rows go), and its text stays until the page's purge.
 */
export async function deletePageComment(ctx: RequestContext, pageId: string, commentId: string): Promise<{ deleted: true; basis: 'author' | 'moderation'; replies: number }> {
    await assertCanCommentOnPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const page = await loadCommentablePage(db, ctx, pageId);
        const locked = await PageCommentRepository.lock(db, ctx, page.id, commentId);
        if (!locked) commentNotFound();
        const basis =
            commentDeleteBasis(ctx, locked) ??
            (await refusePm(ctx, 'PmComment', commentId, 'COMMENT_DELETE_AUTHOR_OR_ADMIN', "Only the comment's author or one who administers projects can delete it."));
        const replies = locked.parentCommentId === null ? await PageCommentRepository.liveReplyIds(db, ctx, page.id, commentId, PAGE_COMMENT_REPLIES_MAX) : [];
        const ids = [commentId, ...replies];
        await PageCommentRepository.softDelete(db, ctx, page.id, ids);
        await MentionRepository.removeForPageComments(db, ctx, page.id, ids);
        await PageSearchVectorRepository.removeForComments(db, ctx, page.id, ids);
        await FileRepository.softDeleteAttachments(db, ctx, onPage(page.id), { commentIds: ids }, new Date());
        await AttachmentSearchVectorRepository.removeForComments(db, ctx, { pageId: page.id }, ids);
        const moderation = basis === 'moderation';
        const say = await auditWords(db, ctx, page.projectId);
        await logEvent(db, ctx, {
            action: moderation ? 'COMMENT_MODERATED' : 'PAGE_COMMENT_DELETED',
            entityType: 'PmComment',
            entityId: commentId,
            details: moderation ? `Deleted another member's comment on the page ${say(page.title)} (moderation)` : `Deleted a comment on the page ${say(page.title)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'deleted', summary: moderation ? 'moderation' : 'author' },
            metadata: { pageId: page.id, basis, authorUserId: locked.authorUserId, replyIds: replies },
        });
        return { deleted: true as const, basis, replies: replies.length };
    });
}

/** Resolve or reopen a conversation: anyone who may comment on the page (decision 355); a root only. */
export async function resolvePageComment(ctx: RequestContext, pageId: string, commentId: string, resolved: boolean): Promise<PageCommentData> {
    await assertCanCommentOnPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const page = await loadCommentablePage(db, ctx, pageId);
        const locked = await PageCommentRepository.lock(db, ctx, page.id, commentId);
        if (!locked) commentNotFound();
        if (locked.parentCommentId !== null) throw badRequest('Resolve the conversation, not a reply.', { reason: 'RESOLVE_REPLY' });
        if (await PageCommentRepository.setResolved(db, ctx, page.id, commentId, resolved)) {
            const say = await auditWords(db, ctx, page.projectId);
            await logEvent(db, ctx, {
                action: resolved ? 'PAGE_COMMENT_RESOLVED' : 'PAGE_COMMENT_REOPENED',
                entityType: 'PmComment',
                entityId: commentId,
                details: `${resolved ? 'Resolved' : 'Reopened'} a comment on the page ${say(page.title)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'PmComment', operation: 'updated', summary: resolved ? 'resolved' : 'reopened' },
                metadata: { pageId: page.id },
            });
        }
        const mentions = (await MentionRepository.listForComments(db, ctx, [commentId])).get(commentId) ?? [];
        const row = (await PageCommentRepository.get(db, ctx, page.id, commentId)) ?? commentNotFound();
        return toDto(ctx, row, mentions, (await filesOf(db, ctx, page.id, [row])).get(row.id));
    });
}
