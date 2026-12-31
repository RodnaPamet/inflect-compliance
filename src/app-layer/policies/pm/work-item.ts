/**
 * Gates for the PM module's work items (Islestone module A2; Islestone's
 * `work-item.policies.ts`, same licensor).
 *
 * Each key is the module's `pm_work_items.*` (the person's role in the module
 * decides it, owner decision 802), never inflect's coarse tier: module code
 * asks keys. Which items a reader sees is project visibility, a predicate
 * every repository read and write carries (`./project-visibility.ts`), never
 * a per-item check here.
 *
 * Each gate is a predicate (`may…`, for a page that offers the act) and an
 * assertion that asks the module gate first and writes `AUTHZ_DENIED` on a
 * refusal (`assertPm`).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

type Viewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'view');
export const mayCreateWorkItem = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'create');
export const mayEditWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'edit');
export const mayAssignWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'assign');
export const mayCommentOnWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'comment');
export const mayDeleteWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'delete');
export const mayDelegateWorkItems = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'delegate');

export const assertCanReadWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'view'], 'WorkItem', id);
export const assertCanCreateWorkItem = (ctx: RequestContext) => assertPm(ctx, ['pm_work_items', 'create'], 'WorkItem');
/** Edit, relate, link, label and move work items. */
export const assertCanEditWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'edit'], 'WorkItem', id);
/** (Re)assign: its own key, so a role may edit while withholding moving work onto other people. */
export const assertCanAssignWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'assign'], 'WorkItem', id);
export const assertCanCommentOnWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'comment'], 'WorkItem', id);
/** Delete and restore. */
export const assertCanDeleteWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'delete'], 'WorkItem', id);
/** Hand an item to an agent (6.3a): its own key, since it puts a program to work under the person's name. */
export const assertCanDelegateWorkItems = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_work_items', 'delegate'], 'WorkItem', id);
