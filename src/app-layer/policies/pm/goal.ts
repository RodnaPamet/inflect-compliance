/**
 * Who may read and change the PM module's goals and initiatives (Islestone
 * module A16; Islestone's `goal.policies.ts`, sub-phase 3.2, same licensor;
 * its owner decisions 211, 213 and 214), on the module's keys (the module
 * map, section 5): `pm_goals.view` reads goals and initiatives,
 * `pm_goals.manage` creates, changes, archives, deletes and restores them and
 * sets their health. The module's Owners, Admins and Members hold both,
 * Viewers `view`, a Guest nothing. The keys come from the person's role in
 * the module (owner decision 802).
 *
 * A project's initiative is a project field (`pm_projects.edit`) and an
 * item's goal a work-item field (`pm_work_items.edit`); naming one also asks
 * `pm_goals.view`, clearing one asks only the field's key.
 *
 * Health is a person's own judgement (decision 214): never an API key's, an
 * agent's or a job's (`isPersonContext`).
 *
 * Each rule is a predicate the pages ask on the server (`goalAffordances`)
 * and the usecases assert (`assertPm`, which audits a refusal).
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';
import type { GoalAffordances } from '@/lib/pm/goals/types';

import { mayEditProject } from './work-config';
import { mayEditWorkItems } from './work-item';

export type GoalViewer = Pick<RequestContext, 'appPermissions'>;
export type GoalEntity = 'Goal' | 'Initiative';

export const mayReadGoals = (ctx: GoalViewer) => holdsPmKey(ctx, 'pm_goals', 'view');
export const mayManageGoals = (ctx: GoalViewer) => mayReadGoals(ctx) && holdsPmKey(ctx, 'pm_goals', 'manage');
/** Set a goal's or an initiative's health: the key, as a person. */
export const maySetHealth = (ctx: RequestContext) => mayManageGoals(ctx) && isPersonContext(ctx);

/** What a page offers its viewer: each is the predicate its usecase asserts. */
export function goalAffordances(ctx: RequestContext): GoalAffordances {
    const view = mayReadGoals(ctx);
    return {
        view,
        manage: mayManageGoals(ctx),
        setHealth: maySetHealth(ctx),
        linkProject: view && mayEditProject(ctx),
        setItemGoal: view && mayEditWorkItems(ctx),
    };
}

/** The module gate and `pm_goals.view`, a refusal audited. */
export const assertCanReadGoals = (ctx: RequestContext, entity: GoalEntity = 'Goal', id = '-') => assertPm(ctx, ['pm_goals', 'view'], entity, id);
/** The module gate and `pm_goals.manage`, a refusal audited. */
export const assertCanManageGoals = (ctx: RequestContext, entity: GoalEntity = 'Goal', id = '-') => assertPm(ctx, ['pm_goals', 'manage'], entity, id);

/** The gate of a health write: the module, `pm_goals.manage`, then a person (decision 214), each refusal audited. */
export async function assertCanSetHealth(ctx: RequestContext, entity: GoalEntity, id: string): Promise<void> {
    await assertCanManageGoals(ctx, entity, id);
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, entity, id, 'NOT_A_PERSON', 'Health is set by the signed-in person, never by an API key, an agent or a job.');
    }
}
