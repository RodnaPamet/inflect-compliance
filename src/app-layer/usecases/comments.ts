/**
 * COMMENTS ON CONTROLS, EVIDENCE, FINDINGS AND AUDIT CHECKLIST ITEMS (auditor
 * step 8, #6037; owner decisions 2026-11-30).
 *
 * The ONLY writer of `Comment` (`tests/guards/comment-single-write-seam.test.ts`).
 *
 *   • A top-level comment starts a discussion thread; a reply sits under it,
 *     one level deep. A reply to a reply goes into the same thread.
 *   • The author edits their own comment (it then shows "edited") and removes
 *     it; `comments.moderate` removes anybody's. A removed comment keeps its
 *     row with its text gone, so its replies survive.
 *   • Reading a thread takes the item's view key; posting adds
 *     `comments.create`. Nothing here asks a write key of the item, so
 *     commenting never grants editing it.
 *   • The text is sanitised on write and encrypted at rest. No audit row and no
 *     notification carries it: the trail records that a comment was added,
 *     edited or removed, and on what.
 *   • A new comment notifies the item's owner or assignee (a control's and
 *     evidence's owner, a finding's assignee and the person who raised it; a
 *     checklist item has none) and, for a reply, the thread's earlier
 *     commenters — minus the commenter, and only members who can read the
 *     item. Bell only. A notification failure never undoes the comment.
 */
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { logger } from '@/lib/observability/logger';
import { computePermissions } from '@/lib/tenant-context';
import { getPermissionsForRole, parsePermissionsJson } from '@/lib/permissions';
import { recordLabel } from '@/lib/notifications/stock-notifications';
import {
    evidenceRequestLabel,
    MAX_PEOPLE_PER_SIDE,
    maySeeEvidenceRequest,
    neverSent,
    type EvidenceRequestStatus,
} from '@/lib/audit-evidence-requests/rules';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { clientRefusal, isClientVisibleStatus } from '@/lib/client/scope-rules';
import { restrictionsOf } from '@/lib/audit-evidence-requests/restrictions';
import { assertClientMay, clientEvidenceRequestWhere, clientViewerOf } from '../policies/client-scope';
import {
    COMMENT_MAX_LENGTH,
    COMMENT_TARGET_COLUMN,
    COMMENT_TARGET_TYPES,
    commentEditRefusal,
    commentRemoveRefusal,
    mayCommentOn,
    mayReadCommentTarget,
    type CommentTargetType,
    type CommentViewer,
} from '@/lib/comments/comment-rules';
import {
    assertCanCommentOn,
    assertCanEditComment,
    assertCanReadCommentTarget,
    assertCanRemoveComment,
} from '../policies/comment.policies';
import { createCommentNotifications } from '../notifications/comment';
import { choicesOf, readRequestBellChoices } from '../notifications/evidence-request-bells';
import { clientRequestPath } from '../notifications/client-links';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many comments are read for one item; one more says it was cut. */
export const COMMENT_READ_CAP = 500;

export interface CommentTarget {
    type: CommentTargetType;
    id: string;
}

/** The audit trail's entity for each kind of item. */
const TARGET_ENTITY: Record<CommentTargetType, string> = {
    CONTROL: 'Control',
    EVIDENCE: 'Evidence',
    FINDING: 'Finding',
    AUDIT_CHECKLIST_ITEM: 'AuditChecklistItem',
    EVIDENCE_REQUEST: 'AuditEvidenceRequest',
};

/** A request's page opens on its discussion from this: a bell about a comment leads to the comment. */
const DISCUSSION_TAB = 'tab=discussion';

interface LoadedTarget {
    /** The item as a notification names it, from plaintext columns only. */
    label: string;
    /** The bell's link, without the tenant prefix. */
    path: string;
    /** Its owner or assignee: whom a new comment notifies. */
    ownerIds: string[];
    /**
     * A request's Clients who are told of a new comment, and their page
     * (Infleqt Audit 3e): the people it is asked of while a Client may read it.
     * A Client holds no comment key, so the permission filter that admits the
     * firm's members would leave them out. Their link is the request's client
     * page (`clientRequestPath`).
     */
    clientAskedIds?: string[];
}

/**
 * A request's Client audience for a comment bell: the people it is asked of,
 * while the status is one a Client sees (a draft or a cancelled request tells
 * no Client). Which of them really are Clients is decided by their membership
 * in `commentRecipients`.
 */
function clientAudienceOf(
    status: EvidenceRequestStatus,
    requestees: ReadonlyArray<{ userId: string }>,
): Pick<LoadedTarget, 'clientAskedIds'> {
    if (!isClientVisibleStatus(status)) return {};
    return { clientAskedIds: requestees.map((p) => p.userId) };
}

/** The item, read in the tenant, or a 404. Never a removed (soft-deleted) one. */
async function loadTarget(db: PrismaTx, ctx: RequestContext, target: CommentTarget): Promise<LoadedTarget> {
    const where = { id: target.id, tenantId: ctx.tenantId };
    switch (target.type) {
        case 'CONTROL': {
            const c = await db.control.findFirst({
                where: { ...where, deletedAt: null },
                select: { id: true, code: true, name: true, ownerUserId: true },
            });
            if (!c) throw notFound('Control not found');
            return { label: recordLabel(c.name, c.code), path: `/controls/${c.id}`, ownerIds: c.ownerUserId ? [c.ownerUserId] : [] };
        }
        case 'EVIDENCE': {
            const e = await db.evidence.findFirst({
                where: { ...where, deletedAt: null },
                select: { id: true, title: true, ownerUserId: true },
            });
            if (!e) throw notFound('Evidence not found');
            return { label: recordLabel(e.title), path: `/evidence?ev=${e.id}`, ownerIds: e.ownerUserId ? [e.ownerUserId] : [] };
        }
        case 'FINDING': {
            const f = await db.finding.findFirst({
                where: { ...where, deletedAt: null },
                select: { id: true, title: true, assigneeUserId: true, raisedByUserId: true },
            });
            if (!f) throw notFound('Finding not found');
            const ownerIds = [f.assigneeUserId, f.raisedByUserId].filter((x): x is string => Boolean(x));
            return { label: recordLabel(f.title), path: `/findings?finding=${f.id}`, ownerIds };
        }
        case 'AUDIT_CHECKLIST_ITEM': {
            const item = await db.auditChecklistItem.findFirst({
                where,
                select: { id: true, auditId: true, audit: { select: { title: true, deletedAt: true } } },
            });
            if (!item || item.audit.deletedAt) throw notFound('Checklist item not found');
            // The prompt is encrypted, so the audit's title names the item. A
            // checklist item has no owner field: only a reply notifies, its
            // thread's earlier commenters.
            return { label: recordLabel(item.audit.title), path: `/audits?selected=${item.auditId}`, ownerIds: [] };
        }
        case 'EVIDENCE_REQUEST': {
            const r = await db.auditEvidenceRequest.findFirst({
                where,
                select: {
                    id: true,
                    number: true,
                    status: true,
                    openedAt: true,
                    audit: { select: { deletedAt: true } },
                    requesters: { select: { userId: true }, take: MAX_PEOPLE_PER_SIDE },
                    requestees: { select: { userId: true }, take: MAX_PEOPLE_PER_SIDE },
                },
            });
            // A request never sent (a draft, or a draft that was cancelled) is
            // the auditor side's working copy: it reads as missing to anybody
            // not doing fieldwork, and its requestees are not told.
            if (!r || r.audit.deletedAt || !maySeeEvidenceRequest(ctx, r)) {
                throw notFound('Evidence request not found');
            }
            const ownerIds = [
                ...r.requesters.map((p) => p.userId),
                ...(neverSent(r) ? [] : r.requestees.map((p) => p.userId)),
            ];
            return {
                label: evidenceRequestLabel(r.number),
                path: `/audits/requests/${r.id}?${DISCUSSION_TAB}`,
                ownerIds,
                ...clientAudienceOf(r.status as EvidenceRequestStatus, r.requestees),
            };
        }
    }
}

const commentSelect = {
    id: true,
    parentId: true,
    body: true,
    authorUserId: true,
    editedAt: true,
    removedAt: true,
    createdAt: true,
    controlId: true,
    evidenceId: true,
    findingId: true,
    auditChecklistItemId: true,
    evidenceRequestId: true,
    author: { select: { id: true, name: true } },
} as const satisfies Prisma.CommentSelect;

type CommentRow = Prisma.CommentGetPayload<{ select: typeof commentSelect }>;

export interface CommentView {
    id: string;
    parentId: string | null;
    /** NULL once removed. */
    body: string | null;
    author: { id: string; name: string | null };
    createdAt: string;
    editedAt: string | null;
    removed: boolean;
    canEdit: boolean;
    canRemove: boolean;
}

export interface CommentThreadView extends CommentView {
    replies: CommentView[];
}

function toView(ctx: RequestContext, row: CommentRow): CommentView {
    return {
        id: row.id,
        parentId: row.parentId,
        body: row.removedAt ? null : row.body,
        author: { id: row.author.id, name: row.author.name },
        createdAt: row.createdAt.toISOString(),
        editedAt: row.editedAt ? row.editedAt.toISOString() : null,
        removed: Boolean(row.removedAt),
        canEdit: commentEditRefusal(ctx, row) === null,
        canRemove: commentRemoveRefusal(ctx, row) === null,
    };
}

/** The kind of item a stored comment is on. */
function targetOf(
    row: Pick<CommentRow, 'controlId' | 'evidenceId' | 'findingId' | 'auditChecklistItemId' | 'evidenceRequestId'>,
): CommentTarget {
    for (const type of COMMENT_TARGET_TYPES) {
        const id = row[COMMENT_TARGET_COLUMN[type]];
        if (id) return { type, id };
    }
    // The CHECK `Comment_exactly_one_target` makes this unreachable.
    throw new ConflictError('This comment is on no item.');
}

function cleanBody(raw: string): string {
    const body = sanitizePlainText(raw).trim();
    if (!body) throw badRequest('A comment needs some text.', { reason: 'COMMENT_EMPTY' });
    if (body.length > COMMENT_MAX_LENGTH) {
        throw badRequest('A comment can be at most 10,000 characters long.', { reason: 'COMMENT_TOO_LONG' });
    }
    return body;
}

/**
 * An item's discussion threads: top-level comments oldest first, each with its
 * replies oldest first.
 */
export async function listComments(ctx: RequestContext, target: CommentTarget) {
    assertCanReadCommentTarget(ctx, target.type);
    return runInTenantContext(ctx, async (db) => {
        await loadTarget(db, ctx, target);
        const rows = await db.comment.findMany({
            where: { tenantId: ctx.tenantId, [COMMENT_TARGET_COLUMN[target.type]]: target.id },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: commentSelect,
            take: COMMENT_READ_CAP + 1,
        });
        const truncated = rows.length > COMMENT_READ_CAP;
        const threads: CommentThreadView[] = [];
        const byId = new Map<string, CommentThreadView>();
        for (const row of rows.slice(0, COMMENT_READ_CAP)) {
            const view = toView(ctx, row);
            if (row.parentId === null) {
                const thread = { ...view, replies: [] };
                threads.push(thread);
                byId.set(row.id, thread);
            } else {
                byId.get(row.parentId)?.replies.push(view);
            }
        }
        return { threads, truncated, canComment: mayCommentOn(ctx, target.type) };
    });
}

/** How many standing top-level comments each of the given checklist items has. */
export async function countChecklistItemThreads(
    db: PrismaTx,
    ctx: RequestContext,
    itemIds: readonly string[],
): Promise<Map<string, number>> {
    if (itemIds.length === 0 || !mayReadCommentTarget(ctx, 'AUDIT_CHECKLIST_ITEM')) return new Map();
    const groups = await db.comment.groupBy({
        by: ['auditChecklistItemId'],
        where: { tenantId: ctx.tenantId, auditChecklistItemId: { in: [...itemIds] }, parentId: null, removedAt: null },
        _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.auditChecklistItemId as string, g._count._all]));
}

export interface AddCommentInput {
    targetType: CommentTargetType;
    targetId: string;
    body: string;
    /** The comment this answers: a thread's top-level comment, or one of its replies. */
    parentId?: string | null;
}

/** Post a comment, or a reply in a thread. */
export async function addComment(ctx: RequestContext, input: AddCommentInput): Promise<CommentView> {
    const target: CommentTarget = { type: input.targetType, id: input.targetId };
    await assertCanCommentOn(ctx, target.type, target.id);
    const body = cleanBody(input.body);
    const column = COMMENT_TARGET_COLUMN[target.type];

    const { view, loaded, threadId } = await runInTenantContext(ctx, async (db) => {
        const loaded = await loadTarget(db, ctx, target);
        let threadId: string | null = null;
        if (input.parentId) {
            const parent = await db.comment.findFirst({
                where: { id: input.parentId, tenantId: ctx.tenantId, [column]: target.id },
                select: { id: true, parentId: true },
            });
            if (!parent) throw notFound('Comment not found');
            // A reply to a reply goes into the same thread.
            threadId = parent.parentId ?? parent.id;
        }
        const row = await db.comment.create({
            data: { tenantId: ctx.tenantId, [column]: target.id, parentId: threadId, body, authorUserId: ctx.userId },
            select: commentSelect,
        });
        await logEvent(db, ctx, {
            action: 'COMMENT_ADDED',
            entityType: TARGET_ENTITY[target.type],
            entityId: target.id,
            details: threadId ? 'Reply added' : 'Comment added',
            detailsJson: {
                category: 'custom',
                event: 'comment_added',
                commentId: row.id,
                threadId,
                targetType: target.type,
            },
        });
        return { view: toView(ctx, row), loaded, threadId };
    });

    await notifyCommentRecipients(ctx, target, loaded, view.id, threadId);
    return view;
}

// ─── A Client on an evidence request (Infleqt Audit 3b) ─────────────

/**
 * The request a Client sees, its facts for the 2b scope, and the target the
 * comment code reads. A request it does not see reads as missing.
 */
async function loadClientRequestTarget(db: PrismaTx, ctx: RequestContext, requestId: string) {
    const r = await db.auditEvidenceRequest.findFirst({
        where: { AND: [clientEvidenceRequestWhere(ctx), { id: requestId }] },
        select: {
            id: true,
            number: true,
            status: true,
            audit: { select: { status: true } },
            restrictClientVisibility: true,
            restrictClientDownloads: true,
            restrictClientColleagues: true,
            requesters: { select: { userId: true }, take: MAX_PEOPLE_PER_SIDE },
            requestees: { select: { userId: true }, take: MAX_PEOPLE_PER_SIDE },
        },
    });
    if (!r) throw notFound('Evidence request not found');
    const facts = {
        status: r.status as EvidenceRequestStatus,
        requesteeIds: r.requestees.map((p) => p.userId),
        auditReadOnly: isAuditReadOnly(r.audit.status),
        restrictions: restrictionsOf(r),
    };
    const loaded: LoadedTarget = {
        label: evidenceRequestLabel(r.number),
        path: `/audits/requests/${r.id}?${DISCUSSION_TAB}`,
        ownerIds: [...r.requesters.map((p) => p.userId), ...r.requestees.map((p) => p.userId)],
        ...clientAudienceOf(r.status as EvidenceRequestStatus, r.requestees),
    };
    return { facts, loaded };
}

/**
 * A request's discussion, for a Client who sees the request (Infleqt Audit 3b,
 * #6237). The thread is the one the auditors write in: a request's comments
 * are the conversation between the firm and the people it asked. A Client
 * holds no comment key, so it edits and removes nothing here.
 */
export async function listClientRequestComments(ctx: RequestContext, requestId: string) {
    return runInTenantContext(ctx, async (db) => {
        const { facts } = await loadClientRequestTarget(db, ctx, requestId);
        await assertClientMay(ctx, requestId, facts, 'READ');
        const rows = await db.comment.findMany({
            where: { tenantId: ctx.tenantId, evidenceRequestId: requestId },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: commentSelect,
            take: COMMENT_READ_CAP + 1,
        });
        const truncated = rows.length > COMMENT_READ_CAP;
        const threads: CommentThreadView[] = [];
        const byId = new Map<string, CommentThreadView>();
        for (const row of rows.slice(0, COMMENT_READ_CAP)) {
            const view = { ...toView(ctx, row), canEdit: false, canRemove: false };
            if (row.parentId === null) {
                const thread = { ...view, replies: [] };
                threads.push(thread);
                byId.set(row.id, thread);
            } else {
                byId.get(row.parentId)?.replies.push(view);
            }
        }
        const viewer = clientViewerOf(ctx);
        return { threads, truncated, canComment: viewer !== null && clientRefusal(viewer, facts, 'COMMENT') === null };
    });
}

/** A Client posts on a request asked of it, or replies in its thread. */
export async function addClientRequestComment(
    ctx: RequestContext,
    requestId: string,
    input: { body: string; parentId?: string | null },
): Promise<CommentView> {
    const body = cleanBody(input.body);
    const target: CommentTarget = { type: 'EVIDENCE_REQUEST', id: requestId };
    const { view, loaded, threadId } = await runInTenantContext(ctx, async (db) => {
        const { facts, loaded } = await loadClientRequestTarget(db, ctx, requestId);
        await assertClientMay(ctx, requestId, facts, 'COMMENT');
        let threadId: string | null = null;
        if (input.parentId) {
            const parent = await db.comment.findFirst({
                where: { id: input.parentId, tenantId: ctx.tenantId, evidenceRequestId: requestId },
                select: { id: true, parentId: true },
            });
            if (!parent) throw notFound('Comment not found');
            threadId = parent.parentId ?? parent.id;
        }
        const row = await db.comment.create({
            data: { tenantId: ctx.tenantId, evidenceRequestId: requestId, parentId: threadId, body, authorUserId: ctx.userId },
            select: commentSelect,
        });
        await logEvent(db, ctx, {
            action: 'COMMENT_ADDED',
            entityType: TARGET_ENTITY.EVIDENCE_REQUEST,
            entityId: requestId,
            details: threadId ? 'Reply added' : 'Comment added',
            detailsJson: {
                category: 'custom',
                event: 'comment_added',
                commentId: row.id,
                threadId,
                targetType: 'EVIDENCE_REQUEST',
                by: 'client',
            },
        });
        return { view: { ...toView(ctx, row), canEdit: false, canRemove: false }, loaded, threadId };
    });
    await notifyCommentRecipients(ctx, target, loaded, view.id, threadId);
    return view;
}

async function loadComment(db: PrismaTx, ctx: RequestContext, commentId: string) {
    const row = await db.comment.findFirst({ where: { id: commentId, tenantId: ctx.tenantId }, select: commentSelect });
    if (!row) throw notFound('Comment not found');
    return row;
}

/** The author changes their own comment's text. */
export async function editComment(ctx: RequestContext, commentId: string, input: { body: string }): Promise<CommentView> {
    const body = cleanBody(input.body);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadComment(db, ctx, commentId);
        const target = targetOf(row);
        assertCanReadCommentTarget(ctx, target.type);
        await assertCanEditComment(ctx, commentId, row);
        const changed = await db.comment.updateMany({
            where: { id: commentId, tenantId: ctx.tenantId, removedAt: null, authorUserId: ctx.userId },
            data: { body, editedAt: new Date() },
        });
        if (changed.count !== 1) {
            throw new ConflictError('This comment changed while you were editing it. Reload it and try again.', {
                reason: 'COMMENT_CHANGED',
            });
        }
        await logEvent(db, ctx, {
            action: 'COMMENT_EDITED',
            entityType: TARGET_ENTITY[target.type],
            entityId: target.id,
            details: 'Comment edited',
            detailsJson: { category: 'custom', event: 'comment_edited', commentId, targetType: target.type },
        });
        return toView(ctx, await loadComment(db, ctx, commentId));
    });
}

/**
 * Remove a comment: the author's own, or anybody's under `comments.moderate`.
 * The row stays, with its text gone, so a thread keeps its replies.
 */
export async function removeComment(ctx: RequestContext, commentId: string): Promise<CommentView> {
    return runInTenantContext(ctx, async (db) => {
        const row = await loadComment(db, ctx, commentId);
        const target = targetOf(row);
        assertCanReadCommentTarget(ctx, target.type);
        await assertCanRemoveComment(ctx, commentId, row);
        const changed = await db.comment.updateMany({
            where: { id: commentId, tenantId: ctx.tenantId, removedAt: null },
            data: { body: null, removedAt: new Date(), removedByUserId: ctx.userId },
        });
        if (changed.count !== 1) {
            throw new ConflictError('This comment has been removed and can no longer be changed.', {
                reason: 'COMMENT_REMOVED',
            });
        }
        await logEvent(db, ctx, {
            action: 'COMMENT_REMOVED',
            entityType: TARGET_ENTITY[target.type],
            entityId: target.id,
            details: 'Comment removed',
            detailsJson: {
                category: 'custom',
                event: 'comment_removed',
                commentId,
                targetType: target.type,
                byModerator: row.authorUserId !== ctx.userId,
            },
        });
        return toView(ctx, await loadComment(db, ctx, commentId));
    });
}

// ─── Notifications ──────────────────────────────────────────────────

/**
 * Who a new comment notifies: the item's owner or assignee and, for a reply,
 * everybody who already commented in the thread — minus the commenter, and
 * only ACTIVE members whose own permissions read the item.
 */
export async function commentRecipients(
    db: PrismaTx,
    ctx: RequestContext,
    target: CommentTarget,
    ownerIds: readonly string[],
    threadId: string | null,
    clientAskedIds: readonly string[] = [],
): Promise<string[]> {
    const clientsAsked = new Set(clientAskedIds);
    const candidates = new Set([...ownerIds, ...clientAskedIds]);
    if (threadId) {
        const earlier = await db.comment.findMany({
            where: { tenantId: ctx.tenantId, OR: [{ id: threadId }, { parentId: threadId }] },
            select: { authorUserId: true },
            distinct: ['authorUserId'],
            take: COMMENT_READ_CAP,
        });
        for (const c of earlier) candidates.add(c.authorUserId);
    }
    // Infleqt Audit 4Uk: a person's own bell for an evidence request. OFF hears
    // no comment on it; ON hears every one, once the request was sent (one
    // never sent is the auditor side's working copy, read only by fieldwork).
    // A Client asked to answer holds no bell, so is always told.
    if (target.type === 'EVIDENCE_REQUEST') {
        const choices = choicesOf(await readRequestBellChoices(db, ctx.tenantId, [target.id]), target.id);
        for (const id of choices.off) if (!clientsAsked.has(id)) candidates.delete(id);
        if (choices.on.size > 0) {
            const request = await db.auditEvidenceRequest.findFirst({
                where: { tenantId: ctx.tenantId, id: target.id },
                select: { status: true, openedAt: true },
            });
            if (request && !neverSent(request)) for (const id of choices.on) candidates.add(id);
        }
    }
    candidates.delete(ctx.userId);
    if (candidates.size === 0) return [];

    const memberships = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: [...candidates] }, status: 'ACTIVE' },
        select: { userId: true, role: true, customRole: { select: { baseRole: true, permissionsJson: true } } },
        take: candidates.size,
    });
    return memberships
        .filter((m) => {
            // A Client is told only of a request asked of it (Infleqt Audit 3e);
            // it holds no key, so the reader rule below would never admit it.
            if (m.role === 'CLIENT') return target.type === 'EVIDENCE_REQUEST' && clientsAsked.has(m.userId);
            const role = m.customRole?.baseRole ?? m.role;
            const viewer: CommentViewer = {
                userId: m.userId,
                permissions: computePermissions(role),
                appPermissions: m.customRole
                    ? parsePermissionsJson(m.customRole.permissionsJson, m.customRole.baseRole)
                    : getPermissionsForRole(m.role),
            };
            return mayReadCommentTarget(viewer, target.type);
        })
        .map((m) => m.userId)
        .sort();
}

async function notifyCommentRecipients(
    ctx: RequestContext,
    target: CommentTarget,
    loaded: LoadedTarget,
    commentId: string,
    threadId: string | null,
): Promise<void> {
    if (!ctx.tenantSlug) return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const clientAskedIds = loaded.clientAskedIds ?? [];
            const recipients = await commentRecipients(db, ctx, target, loaded.ownerIds, threadId, clientAskedIds);
            await createCommentNotifications(db, recipients, {
                tenantId: ctx.tenantId,
                commentId,
                isReply: threadId !== null,
                label: loaded.label,
                linkUrl: `/t/${ctx.tenantSlug}${loaded.path}`,
                ...(clientAskedIds.length > 0
                    ? { clientLinkUrl: `${clientRequestPath(ctx.tenantSlug!, target.id)}?${DISCUSSION_TAB}`, clientUserIds: clientAskedIds }
                    : {}),
            });
        });
    } catch (err) {
        logger.warn('failed to notify comment recipients', {
            component: 'comments',
            commentId,
            targetType: target.type,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}
