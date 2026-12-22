/**
 * Who may read, record and change the PM module's checklists (Islestone module
 * A33a; Islestone's `checklist.policies.ts`, sub-phase 4.5a, same licensor; its
 * owner decision 467), on the module's keys: `pm_checklists.view` reads checklists
 * (a workspace checklist to every holder, a project's to readers of that
 * project); `pm_checklists.manage` creates, changes (a new version), archives
 * and restores a project's checklists; a workspace checklist also asks
 * `pm_admin.manage`, as a workspace recipient list does; `pm_checklists.record`
 * starts a checklist record, records its results and completes it. The module's
 * Owners, Admins and Members hold all three, Viewers `view`, a Guest nothing.
 *
 * Each rule is a predicate the pages ask on the server (`checklistAffordances`)
 * and the usecases assert (`assertPm`, which audits a refusal).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';
import type { ChecklistAffordances } from '@/lib/pm/checklists/types';

import { mayManageWorkConfig } from './work-config';

export type ChecklistViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadChecklists = (ctx: ChecklistViewer) => holdsPmKey(ctx, 'pm_checklists', 'view');
/** Starting a checklist record and recording its results. */
export const mayRecordChecklists = (ctx: ChecklistViewer) => mayReadChecklists(ctx) && holdsPmKey(ctx, 'pm_checklists', 'record');
export const mayManageProjectChecklists = (ctx: ChecklistViewer) => mayReadChecklists(ctx) && holdsPmKey(ctx, 'pm_checklists', 'manage');
export const mayManageWorkspaceChecklists = (ctx: ChecklistViewer) => mayManageProjectChecklists(ctx) && mayManageWorkConfig(ctx);

/** Whether the viewer may manage a checklist of this scope (`null`: the workspace). */
export const mayManageChecklistsOf = (ctx: ChecklistViewer, projectId: string | null) => (projectId === null ? mayManageWorkspaceChecklists(ctx) : mayManageProjectChecklists(ctx));

/** What a page offers its viewer: each is the predicate its usecase asserts. */
export function checklistAffordances(ctx: ChecklistViewer): ChecklistAffordances {
    return {
        view: mayReadChecklists(ctx),
        record: mayRecordChecklists(ctx),
        manageWorkspaceChecklists: mayManageWorkspaceChecklists(ctx),
        manageProjectChecklists: mayManageProjectChecklists(ctx),
    };
}

/** The module gate and `pm_checklists.view`, a refusal audited. */
export const assertCanReadChecklists = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_checklists', 'view'], 'Checklist', id);

/** The module gate and `pm_checklists.record`, a refusal audited. */
export const assertCanRecordChecklists = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_checklists', 'record'], 'ChecklistRecord', id);

/** The module gate and `pm_checklists.manage`, then `pm_admin.manage` for a workspace checklist, each refusal audited. */
export async function assertCanManageChecklistsOf(ctx: RequestContext, projectId: string | null, id = '-'): Promise<void> {
    await assertPm(ctx, ['pm_checklists', 'manage'], 'Checklist', id);
    if (mayManageChecklistsOf(ctx, projectId)) return;
    await refusePm(ctx, 'Checklist', id, 'CHECKLIST_WORKSPACE_NEEDS_ADMIN', "Changing the workspace's checklists needs the permission to manage Islestone's settings.");
}
