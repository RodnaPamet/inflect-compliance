/**
 * Who does what with files in the PM module (Islestone modules A31 and A32; Islestone's
 * `file.policies.ts` and `attachment.policies.ts`, sub-phases 4.4a to 4.4c,
 * same licensor; its owner decisions 453 and 456), on the module's keys (the
 * module map, section 5):
 *
 *   - the workspace's limits, its switch and its usage are read under
 *     `pm_admin.view` and changed under `pm_admin.manage`;
 *   - a file belongs to what it is attached to, which decides the rest:
 *     attaching to an item takes `pm_work_items.edit`, and attaching while
 *     writing a comment `pm_work_items.comment`. Reading is reading the item
 *     (`pm_work_items.view` and its project's visibility). Removing from an item
 *     takes `pm_work_items.edit`; a comment's file is its author's to remove,
 *     never while the comment is the item's marked answer (Islestone's
 *     decisions 53 and 113), and whoever moderates deletes the whole comment;
 *   - the same for a page (A32a): `pm_pages.view` reads its files, `.edit`
 *     attaches to it and removes, `.comment` attaches while writing a comment,
 *     and an archived project's pages take none of it;
 *   - a held file is allowed under `pm_admin.allow_files`, the module Owner's
 *     alone (A32b; decisions 462 and 520); whoever sees it may ask for a re-check.
 *
 * The assertions ask the module gate first and audit a refusal (`assertPm`).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm } from '@/app-layer/usecases/pm/policy';
import type { PageUploadTarget } from '@/lib/pm/files/attachments';

import { isMarkedAnswer, mayEditComment } from './comment';
import { assertCanCommentOnPages, assertCanEditPages, mayCommentOnPages, mayEditPages } from './page';
import { assertCanCommentOnWorkItems, assertCanEditWorkItems, mayCommentOnWorkItems, mayEditWorkItems } from './work-item';

export const assertCanReadFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantFileSettings', ctx.tenantId);
export const assertCanManageFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'TenantFileSettings', ctx.tenantId);

/** May change the limits and the switch? What the settings page offers (A31c). */
export const mayManageFileSettings = (ctx: Pick<RequestContext, 'appPermissions'>): boolean => ctx.appPermissions.pm_admin.manage;

/** May let a held file out ("Allow this file", A32b). */
export const assertCanAllowFiles = (ctx: RequestContext, attachmentId: string) => assertPm(ctx, ['pm_admin', 'allow_files'], 'Attachment', attachmentId);
export const mayAllowFiles = (ctx: Pick<RequestContext, 'appPermissions'>): boolean => ctx.appPermissions.pm_admin.allow_files;

/** May attach to an item (`WORK_ITEM`), or attach to the comment being written on it (`COMMENT`). */
export const assertCanAttach = (ctx: RequestContext, parent: 'WORK_ITEM' | 'COMMENT', workItemId: string) =>
    parent === 'WORK_ITEM' ? assertCanEditWorkItems(ctx, workItemId) : assertCanCommentOnWorkItems(ctx, workItemId);

type Viewer = Pick<RequestContext, 'userId' | 'appPermissions'>;
interface ItemState {
    answerCommentId: string | null;
    project: { archivedAt: Date | null };
}

/** May attach files to this item, and remove its own? */
export const mayChangeItemFiles = (ctx: Viewer, item: ItemState): boolean => mayEditWorkItems(ctx) && item.project.archivedAt === null;

/** May attach files to a comment they write on this item? */
export const mayAttachToComment = (ctx: Viewer, item: ItemState): boolean => mayCommentOnWorkItems(ctx) && item.project.archivedAt === null;

/** May remove a file of this comment? */
export const mayRemoveCommentFile = (ctx: Viewer, comment: { id: string; authorUserId: string }, item: ItemState): boolean =>
    mayAttachToComment(ctx, item) && mayEditComment(ctx, comment) && !isMarkedAnswer(comment, item);

// ─── Pages (A32a) ─────────────────────────────────────────────────────────

/** May attach to a page (`LISTED`), or attach to the comment being written on it (`COMMENT`). */
export const assertCanAttachToPage = (ctx: RequestContext, target: PageUploadTarget, pageId: string) =>
    target === 'COMMENT' ? assertCanCommentOnPages(ctx, pageId) : assertCanEditPages(ctx, pageId);

/** May attach files to this page, and remove its own? */
export const mayChangePageFiles = (ctx: Viewer, page: { archived: boolean }): boolean => mayEditPages(ctx) && !page.archived;

/** May attach files to a comment they write on this page? */
export const mayAttachToPageComment = (ctx: Viewer, page: { archived: boolean }): boolean => mayCommentOnPages(ctx) && !page.archived;

/** May remove a file of this comment on a page? */
export const mayRemovePageCommentFile = (ctx: Viewer, comment: { authorUserId: string }, page: { archived: boolean }): boolean =>
    mayAttachToPageComment(ctx, page) && mayEditComment(ctx, comment);
