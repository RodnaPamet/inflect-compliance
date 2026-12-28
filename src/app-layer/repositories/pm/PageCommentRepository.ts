/**
 * Comments on a PM page (Islestone module A26b; Islestone's
 * `PageCommentRepository`, sub-phase 4.1d, same licensor; its owner decisions
 * 355 and 356): `PmComment` rows whose parent is a page (`pageId` set,
 * `workItemId` NULL). A root may carry an anchor (two Yjs relative positions)
 * and be resolved; a reply names its root, one level (a trigger). The text is
 * the item-text document and its plain-text projection, both encrypted by the
 * manifest and written together. Every query filters by `tenantId` and
 * `pageId`; the caller has already read the page as readable. Every write
 * records a content-free `page` notice of op `comments` (its decision 487).
 */
import { ofTheWorkspace, projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import { SEARCH_ROW_CAP } from '@/lib/pm/search/query';
import type { RequestContext } from '@/app-layer/types';

import { markKnowledge } from './knowledge-marks';
import { pageNotices } from './page-notices';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** A page's live comments are read at most this many (one past says there are more). */
export const PAGE_COMMENTS_MAX = 1_000;

const SELECT = {
    id: true,
    pageId: true,
    parentCommentId: true,
    authorUserId: true,
    body: true,
    bodyJson: true,
    anchorFrom: true,
    anchorTo: true,
    resolvedAt: true,
    resolvedByUserId: true,
    editedAt: true,
    createdAt: true,
} as const;

/** The fields a lock returns: enough to decide a reply, an edit, a delete or a resolution. */
export interface LockedPageComment {
    id: string;
    parentCommentId: string | null;
    authorUserId: string;
}

export interface NewPageComment {
    pageId: string;
    parentCommentId: string | null;
    /** The plain-text projection. */
    body: string;
    /** The validated document, serialised. */
    bodyJson: string;
    anchor: { from: string; to: string } | null;
}

export class PageCommentRepository {
    /** A page's live comments, oldest first, at most `take`. */
    static async listForPage(db: PrismaTx, ctx: Ctx, pageId: string, take: number) {
        return db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, pageId, deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            select: SELECT,
        });
    }

    /** One live comment of the page. */
    static async get(db: PrismaTx, ctx: Ctx, pageId: string, id: string) {
        return db.pmComment.findFirst({ where: { id, pageId, tenantId: ctx.tenantId, deletedAt: null }, select: SELECT });
    }

    /**
     * One live comment of the page, locked `FOR UPDATE`: a reply locks its
     * root, so a delete of the root (which takes its replies) and the reply's
     * insert meet in order; an edit, a delete and a resolution lock the comment
     * they change.
     */
    static async lock(db: PrismaTx, ctx: Ctx, pageId: string, id: string): Promise<LockedPageComment | null> {
        const rows = await db.$queryRaw<LockedPageComment[]>`
            SELECT "id", "parentCommentId", "authorUserId" FROM "pm"."PmComment"
             WHERE "tenantId" = ${ctx.tenantId} AND "pageId" = ${pageId} AND "id" = ${id} AND "deletedAt" IS NULL
             FOR UPDATE`;
        return rows[0] ?? null;
    }

    static async create(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, input: NewPageComment) {
        const row = await db.pmComment.create({
            data: {
                tenantId: ctx.tenantId,
                pageId: input.pageId,
                parentCommentId: input.parentCommentId,
                authorUserId: ctx.userId,
                body: input.body,
                bodyJson: input.bodyJson,
                anchorFrom: input.anchor?.from ?? null,
                anchorTo: input.anchor?.to ?? null,
            },
            select: SELECT,
        });
        recordNotice(db, ctx.tenantId, ...pageNotices('comments', [input.pageId]));
        markKnowledge(db, ctx, { sources: [{ pageId: input.pageId, commentId: row.id }] });
        return row;
    }

    /** Replace a comment's text (its author's edit), both columns together. */
    static async edit(db: PrismaTx, ctx: Ctx, pageId: string, id: string, text: { body: string; bodyJson: string }): Promise<number> {
        const { count } = await db.pmComment.updateMany({
            where: { id, pageId, tenantId: ctx.tenantId, deletedAt: null },
            data: { body: text.body, bodyJson: text.bodyJson, editedAt: new Date() },
        });
        if (count > 0) {
            recordNotice(db, ctx.tenantId, ...pageNotices('comments', [pageId]));
            markKnowledge(db, ctx, { sources: [{ pageId, commentId: id }] });
        }
        return count;
    }

    /** The live replies of a root, at most `take`. */
    static async liveReplyIds(db: PrismaTx, ctx: Ctx, pageId: string, rootId: string, take: number): Promise<string[]> {
        const rows = await db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, pageId, parentCommentId: rootId, deletedAt: null },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /** Soft-delete the named live comments of the page: the text stays until the page's purge. */
    static async softDelete(db: PrismaTx, ctx: Ctx, pageId: string, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        const { count } = await db.pmComment.updateMany({ where: { tenantId: ctx.tenantId, pageId, id: { in: [...ids] }, deletedAt: null }, data: { deletedAt: new Date() } });
        if (count > 0) {
            recordNotice(db, ctx.tenantId, ...pageNotices('comments', [pageId]));
            markKnowledge(db, ctx, { sources: ids.map((commentId) => ({ pageId, commentId })) });
        }
        return count;
    }

    /** Resolve or reopen a live root comment; whether it changed. */
    static async setResolved(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, pageId: string, id: string, resolved: boolean): Promise<boolean> {
        const { count } = await db.pmComment.updateMany({
            where: { tenantId: ctx.tenantId, pageId, id, parentCommentId: null, deletedAt: null, resolvedAt: resolved ? null : { not: null } },
            data: resolved ? { resolvedAt: new Date(), resolvedByUserId: ctx.userId } : { resolvedAt: null, resolvedByUserId: null },
        });
        if (count > 0) recordNotice(db, ctx.tenantId, ...pageNotices('comments', [pageId]));
        return count > 0;
    }

    /**
     * The plain texts of the live page comments among `ids`, on live pages in a
     * tree the caller reads: a search's comment snippets (A11d).
     */
    static async searchSnippetBodies(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, ids: readonly string[]): Promise<Map<string, string>> {
        if (ids.length === 0) return new Map();
        const rows = await db.pmComment.findMany({
            where: {
                tenantId: ctx.tenantId,
                id: { in: [...ids] },
                deletedAt: null,
                page: { deletedAt: null, OR: [...ofTheWorkspace(v), { project: projectRowVisibilityWhere(v) }] },
            },
            take: SEARCH_ROW_CAP,
            select: { id: true, body: true },
        });
        return new Map(rows.map((r) => [r.id, r.body] as const));
    }
}
