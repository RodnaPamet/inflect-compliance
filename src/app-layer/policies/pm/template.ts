/**
 * Who may see and change a PM project's item templates (Islestone module
 * A7c1; Islestone's `template.policies.ts`, same licensor; its owner
 * decision 71), on the module's keys (the module map, section 5). A template
 * is part of its project: `pm_projects.view` lists and uses them (a create
 * from a template is a create, `pm_work_items.create`), `pm_projects.edit`
 * makes, changes, archives and deletes them. A project template (A7c2) is
 * the workspace's: made from a project, renamed, archived and deleted under
 * `pm_admin.manage` (the module's admins configure), listed and used under
 * `pm_projects.create`.
 *
 * The keys come from the person's role in the module (owner decision 802).
 * Each rule is a predicate the pages ask on the server
 * (`templateAffordances`) and the usecases assert (`assertPm`, which audits
 * a refusal).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

export type TemplateViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadItemTemplates = (ctx: TemplateViewer) => holdsPmKey(ctx, 'pm_projects', 'view');
export const mayManageItemTemplates = (ctx: TemplateViewer) => holdsPmKey(ctx, 'pm_projects', 'edit');
/** List and use project templates: the key that creates a project. */
export const mayUseProjectTemplates = (ctx: TemplateViewer) => holdsPmKey(ctx, 'pm_projects', 'create');
export const mayManageProjectTemplates = (ctx: TemplateViewer) => holdsPmKey(ctx, 'pm_admin', 'manage');

/** What a templates manager offers this viewer, asked on the server. */
export function templateAffordances(ctx: TemplateViewer) {
    return {
        manageItemTemplates: mayManageItemTemplates(ctx),
        useProjectTemplates: mayUseProjectTemplates(ctx),
        manageProjectTemplates: mayManageProjectTemplates(ctx),
    };
}

/** The module gate and `pm_projects.view`, a refusal audited. */
export const assertCanReadItemTemplates = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_projects', 'view'], 'WorkItemTemplate', id);
/** The module gate and `pm_projects.edit`, a refusal audited. */
export const assertCanManageItemTemplates = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_projects', 'edit'], 'WorkItemTemplate', id);
/** The module gate and `pm_projects.create`, a refusal audited. */
export const assertCanUseProjectTemplates = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_projects', 'create'], 'ProjectTemplate', id);
/** The module gate and `pm_admin.manage`, a refusal audited. */
export const assertCanManageProjectTemplates = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_admin', 'manage'], 'ProjectTemplate', id);
