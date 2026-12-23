/**
 * Who may see and change a PM project's milestones (Islestone module A7a;
 * Islestone's `milestone.policies.ts`, same licensor; its owner decision 72),
 * on the module's keys (the module map, section 5). A milestone is part of
 * its project: `pm_projects.view` reads milestones and their progress,
 * `pm_projects.edit` creates, renames, re-dates, reorders and deletes them
 * (the module's Members hold it). Aiming an item at a milestone is an item
 * edit (`pm_work_items.edit`).
 *
 * The keys come from the person's role in the module (owner decision 802).
 * Each rule is a predicate the pages ask on the server
 * (`milestoneAffordances`) and the usecases assert (`assertPm`, which audits
 * a refusal).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

export type MilestoneViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadMilestones = (ctx: MilestoneViewer) => holdsPmKey(ctx, 'pm_projects', 'view');
export const mayManageMilestones = (ctx: MilestoneViewer) => holdsPmKey(ctx, 'pm_projects', 'edit');
/** Aim an item at a milestone: the work-item edit key. */
export const mayAimItems = (ctx: MilestoneViewer) => holdsPmKey(ctx, 'pm_work_items', 'edit');

/** What a milestone page offers this viewer, asked on the server. */
export function milestoneAffordances(ctx: MilestoneViewer) {
    return { manageMilestones: mayManageMilestones(ctx), planItems: mayAimItems(ctx) };
}

/** The module gate and `pm_projects.view`, a refusal audited. */
export const assertCanReadMilestones = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_projects', 'view'], 'Milestone', id);
/** The module gate and `pm_projects.edit`, a refusal audited. */
export const assertCanManageMilestones = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_projects', 'edit'], 'Milestone', id);
