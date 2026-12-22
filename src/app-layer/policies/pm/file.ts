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
 *     writing a comment `pm_work_items.comment`.
 *
 * The assertions ask the module gate first and audit a refusal (`assertPm`).
 */
import type { AttachmentParent } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { assertPm } from '@/app-layer/usecases/pm/policy';

import { assertCanCommentOnWorkItems, assertCanEditWorkItems } from './work-item';

export const assertCanReadFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantFileSettings', ctx.tenantId);
export const assertCanManageFileSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'TenantFileSettings', ctx.tenantId);

/** May attach to an item (`WORK_ITEM`), or attach to the comment being written on it (`COMMENT`). */
export const assertCanAttach = (ctx: RequestContext, parent: AttachmentParent, workItemId: string) =>
    parent === 'WORK_ITEM' ? assertCanEditWorkItems(ctx, workItemId) : assertCanCommentOnWorkItems(ctx, workItemId);
