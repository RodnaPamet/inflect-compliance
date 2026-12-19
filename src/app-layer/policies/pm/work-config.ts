/**
 * Gates for the PM module's work configuration: teams, workflow states, work
 * item types, labels and projects (Islestone module A2; Islestone's
 * `work-config.policies.ts`, same licensor).
 *
 * Islestone's rules, on the module's keys (the module map, section 5): teams,
 * workflows, types and labels are read under `pm_projects.view` and changed
 * under `pm_admin.manage`; projects take `pm_projects.create`, `.edit` and
 * `.archive` (archive, unarchive, delete and restore); a project's custom
 * fields are defined under `pm_projects.edit` (A5a; Islestone's decision 58:
 * members define fields). The keys come from the
 * person's role in the module (owner decision 802), never an inflect role.
 *
 * Each gate is a predicate (`may…`), and an assertion that also asks the
 * module gate (the workspace holds PM) and writes `AUTHZ_DENIED` on a refusal
 * (`assertPm`), so a page offers exactly the writes the usecases admit.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

/** What the predicates read of a caller. */
export type WorkConfigViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadWorkConfig = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_projects', 'view');
export const mayManageWorkConfig = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_admin', 'manage');
export const mayCreateProject = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_projects', 'create');
export const mayEditProject = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_projects', 'edit');
export const mayArchiveProject = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_projects', 'archive');
/** Define a project's custom fields and their options (A5a). */
export const mayManageCustomFields = (ctx: WorkConfigViewer) => holdsPmKey(ctx, 'pm_projects', 'edit');

/** The writes a page offers this viewer: each is the predicate its usecase asserts. */
export function workConfigAffordances(ctx: WorkConfigViewer) {
    return {
        manageWorkConfig: mayManageWorkConfig(ctx),
        createProject: mayCreateProject(ctx),
        editProject: mayEditProject(ctx),
        archiveProject: mayArchiveProject(ctx),
        manageCustomFields: mayManageCustomFields(ctx),
    };
}

/** Read teams, workflow states, types, labels and projects. */
export const assertCanReadWorkConfig = (ctx: RequestContext) => assertPm(ctx, ['pm_projects', 'view']);
/** Create, change and delete teams, workflow states, work item types and labels. */
export const assertCanManageWorkConfig = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage']);
export const assertCanCreateProject = (ctx: RequestContext) => assertPm(ctx, ['pm_projects', 'create'], 'Project');
export const assertCanEditProject = (ctx: RequestContext, projectId = '-') => assertPm(ctx, ['pm_projects', 'edit'], 'Project', projectId);
/** Archive, unarchive, delete and restore a project. */
export const assertCanArchiveProject = (ctx: RequestContext, projectId = '-') => assertPm(ctx, ['pm_projects', 'archive'], 'Project', projectId);
/** Create, rename, reorder and archive a project's custom fields and their options (A5a). */
export const assertCanManageCustomFields = (ctx: RequestContext, projectId = '-') => assertPm(ctx, ['pm_projects', 'edit'], 'CustomField', projectId);
