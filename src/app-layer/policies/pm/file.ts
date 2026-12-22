/**
 * Who does what with files in the PM module (Islestone module A31; Islestone's
 * `file.policies.ts` and `attachment.policies.ts`, sub-phases 4.4a and 4.4b,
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
 *     decisions 53 and 113), and whoever moderates deletes the whole comment.
 *
 * The assertions ask the module gate first and audit a refusal (`assertPm`).
 */
import type { AttachmentParent } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { assertPm } from '@/app-layer/usecases/pm/policy';

import { isMarkedAnswer, mayEditComment } from './comment';
import { assertCanCommentOnWorkItems, assertCanEditWorkItems, mayCommentOnWorkItems, mayEditWorkItems } from './work-item';

export const assertCanReadFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantFileSettings', ctx.tenantId);
export const assertCanManageFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'TenantFileSettings', ctx.tenantId);

/** May change the limits and the switch? What the settings page offers (A31c). */
export const mayManageFileSettings = (ctx: Pick<RequestContext, 'appPermissions'>): boolean => ctx.appPermissions.pm_admin.manage;

/** May attach to an item (`WORK_ITEM`), or attach to the comment being written on it (`COMMENT`). */
export const assertCanAttach = (ctx: RequestContext, parent: AttachmentParent, workItemId: string) =>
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
