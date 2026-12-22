/**
 * The files of pages and canvases (Islestone module A32a; Islestone's
 * `page-attachment.ts`, sub-phase 4.4c, same licensor; its ADR 0017 and owner
 * decisions 452 to 463, 534 and 537). A canvas is a page, so this holds for both.
 *
 *   - A page's own files: whoever edits pages attaches and removes them,
 *     whoever reads the page reads them.
 *   - Its comments' files follow the comment: the author attaches them while
 *     writing and removes them, and the comment's delete takes them.
 *   - The routes are the page's own (`/pm/pages/:pageId/…`), so each carries a
 *     `pm_pages` key, and an item's routes never serve a page's file.
 *
 * The upload, the check, the caps, the gate on a file's bytes and the audit are
 * the items' (`./file-upload.ts`, `./attachment.ts`), not written again.
 */
import { assertCanAttachToPage, mayAttachToPageComment, mayChangePageFiles, mayRemovePageCommentFile } from '@/app-layer/policies/pm/file';
import { assertCanCommentOnPages, assertCanEditPages, assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { FileRepository, onPage } from '@/app-layer/repositories/pm/FileRepository';
import { PageCommentRepository } from '@/app-layer/repositories/pm/PageCommentRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { PageAttachmentsData, PageUploadTarget } from '@/lib/pm/files/attachments';

import { attachingIsOpen, attachmentDataOf, removeInTx, uploadersOf, type FileReadScope } from './attachment';
import { assertUploadable, startUploadInTx } from './file-upload';
import { loadReadablePage } from './page';
import { refusePm } from './policy';

/** The page, readable by the caller, and whether its project is archived. */
async function loadPage(db: PrismaTx, ctx: RequestContext, pageId: string): Promise<{ id: string; archived: boolean }> {
    const { page, scope } = await loadReadablePage(db, ctx, await visibleProjects(ctx, db), pageId);
    return { id: page.id, archived: scope.kind === 'project' && scope.archived };
}

/** The same for a write: an archived project's pages take none. */
async function loadWritablePage(db: PrismaTx, ctx: RequestContext, pageId: string): Promise<{ id: string }> {
    const page = await loadPage(db, ctx, pageId);
    if (page.archived) throw new ConflictError('The project is archived. Unarchive it to change its pages.', { reason: 'PROJECT_ARCHIVED' });
    return page;
}

export interface StartPageUploadInput {
    pageId: string;
    target: PageUploadTarget;
    fileName: string;
    byteCount: bigint;
}

/** A tus creation on a page: the row it returns names the upload. */
export async function startPageUpload(ctx: RequestContext, input: StartPageUploadInput, now: Date = new Date()): Promise<{ id: string }> {
    await assertCanReadPages(ctx, input.pageId);
    await assertCanAttachToPage(ctx, input.target, input.pageId);
    await assertUploadable(input.byteCount);
    return runInPmContext(ctx, async (db) => {
        const page = await loadWritablePage(db, ctx, input.pageId);
        return startUploadInTx(db, ctx, { parent: input.target === 'COMMENT' ? 'COMMENT' : 'PAGE', place: onPage(page.id), fileName: input.fileName, byteCount: input.byteCount }, now);
    });
}

/** A page's own files, and where the reader may attach. */
export async function listPageAttachments(ctx: RequestContext, pageId: string): Promise<PageAttachmentsData> {
    await assertCanReadPages(ctx, pageId);
    return runInPmReadContext(ctx, async (db) => {
        const page = await loadPage(db, ctx, pageId);
        const rows = await FileRepository.listPageAttachments(db, ctx, page.id);
        const names = await uploadersOf(db, ctx, rows);
        const mayChange = mayChangePageFiles(ctx, page);
        const open = await attachingIsOpen(db, ctx);
        return { attachments: rows.map((r) => attachmentDataOf(ctx, r, names, mayChange)), viewer: { attach: open && mayChange, attachToComment: open && mayAttachToPageComment(ctx, page) } };
    });
}

/** Remove one of a page's own files (`pm_pages.edit`). */
export async function removePageAttachment(ctx: RequestContext, pageId: string, attachmentId: string): Promise<{ removed: true }> {
    await assertCanEditPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const page = await loadWritablePage(db, ctx, pageId);
        const row = await FileRepository.lockAttachment(db, ctx, attachmentId);
        if (!row || row.pageId !== page.id || row.parent !== 'PAGE') throw notFound('File not found');
        return removeInTx(db, ctx, row);
    });
}

/** Remove one of a page comment's files: its author only (Islestone's decision 53). */
export async function removePageCommentAttachment(ctx: RequestContext, pageId: string, commentId: string, attachmentId: string): Promise<{ removed: true }> {
    await assertCanCommentOnPages(ctx, pageId);
    return runInPmContext(ctx, async (db) => {
        const page = await loadWritablePage(db, ctx, pageId);
        const comment = await PageCommentRepository.lock(db, ctx, page.id, commentId);
        if (!comment) throw notFound('Comment not found');
        if (!mayRemovePageCommentFile(ctx, comment, { archived: false })) await refusePm(ctx, 'PmComment', commentId, 'COMMENT_FILES_AUTHOR_ONLY', "Only the comment's author can remove its files.");
        const row = await FileRepository.lockAttachment(db, ctx, attachmentId);
        if (!row || row.pageId !== page.id || row.commentId !== commentId) throw notFound('File not found');
        return removeInTx(db, ctx, row);
    });
}

/** The files one page's routes read: its own and its live comments', for whoever reads the page. */
export function filesOfPage(pageId: string): FileReadScope {
    return {
        assertRead: (ctx) => assertCanReadPages(ctx, pageId),
        shows: async (db, ctx, row) => {
            if (row.pageId !== pageId) return false;
            await loadPage(db, ctx, pageId);
            return row.commentId === null || (await PageCommentRepository.get(db, ctx, pageId, row.commentId)) !== null;
        },
    };
}
