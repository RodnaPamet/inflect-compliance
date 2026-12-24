/**
 * Who may see and change a PM team's cycles (Islestone module A6a;
 * Islestone's `cycle.policies.ts`, same licensor; its owner decision 72), on
 * the module's keys (the module map, section 5): `pm_cycles.view` reads
 * cycles, their counts and the burn-up; `pm_cycles.manage` creates, changes
 * and deletes cycles and changes a team's cycle schedule (the module's
 * Members hold both, Viewers `view`). Putting an item in a cycle is an item
 * edit (`pm_work_items.edit`).
 *
 * The keys come from the person's role in the module (owner decision 802).
 * Each rule is a predicate the pages ask on the server (`cycleAffordances`)
 * and the usecases assert (`assertPm`, which audits a refusal).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';

export type CycleViewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadCycles = (ctx: CycleViewer) => holdsPmKey(ctx, 'pm_cycles', 'view');
export const mayManageCycles = (ctx: CycleViewer) => holdsPmKey(ctx, 'pm_cycles', 'manage');
/** Put an item in a cycle: the work-item edit key. */
export const mayPlanItems = (ctx: CycleViewer) => holdsPmKey(ctx, 'pm_work_items', 'edit');

/** What a cycle page offers this viewer, asked on the server. */
export function cycleAffordances(ctx: CycleViewer) {
    return { manageCycles: mayManageCycles(ctx), planItems: mayPlanItems(ctx) };
}

/** The module gate and `pm_cycles.view`, a refusal audited. */
export const assertCanReadCycles = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_cycles', 'view'], 'Cycle', id);
/** The module gate and `pm_cycles.manage`, a refusal audited. */
export const assertCanManageCycles = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_cycles', 'manage'], 'Cycle', id);
