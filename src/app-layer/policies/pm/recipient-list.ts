/**
 * Who may read and change the PM module's recipient lists (Islestone module
 * A12g; Islestone's `recipient-list.policies.ts`, same licensor; its owner
 * decision 140), on the module's keys: whoever reads projects reads the lists
 * (`pm_projects.view`); a workspace list is work configuration, as a team or a
 * label is (`pm_admin.manage`); a project's list is part of the project, as a
 * milestone is (`pm_projects.edit`). Copying a list onto an item's watchers is
 * an item edit (`pm_work_items.edit`), the key adding another watcher takes.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm } from '@/app-layer/usecases/pm/policy';
import type { RecipientListAffordances } from '@/lib/pm/recipient-lists/types';

import { mayEditProject, mayManageWorkConfig, type WorkConfigViewer } from './work-config';

export function recipientListAffordances(ctx: WorkConfigViewer): RecipientListAffordances {
    return { manageWorkspaceLists: mayManageWorkConfig(ctx), manageProjectLists: mayEditProject(ctx) };
}

export const assertCanReadRecipientLists = (ctx: RequestContext) => assertPm(ctx, ['pm_projects', 'view'], 'RecipientList');

/** The key of the list's scope: a project's own, or the workspace's (`null`). */
export const assertCanManageListsOf = (ctx: RequestContext, projectId: string | null) =>
    projectId === null ? assertPm(ctx, ['pm_admin', 'manage'], 'RecipientList') : assertPm(ctx, ['pm_projects', 'edit'], 'RecipientList', projectId);
