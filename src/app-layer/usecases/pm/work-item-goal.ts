/**
 * A work item's own goal (Islestone module A16b; Islestone's
 * `work-item-goal.ts`, sub-phase 3.2a, same licensor; its owner decision 211).
 *
 *   - `WorkItem.goalId` is one goal of the workspace, set by a person on that
 *     item. It may be a goal the item's project's initiative does not serve.
 *     Nothing is inherited: a sub-item does not take its parent's, a new item
 *     does not take its project's initiative's goal, and moving a project to
 *     another initiative rewrites no item. A move to another project or team
 *     keeps it (goals are workspace-wide).
 *   - Setting it is a single-field change (`If-Match` optional, the version
 *     increases) under `pm_work_items.edit`; naming a goal also asks
 *     `pm_goals.view` (clearing needs only the edit key). The goal must be
 *     live (404 `GOAL_NOT_FOUND`) and unarchived (409 `GOAL_ARCHIVED`), read
 *     `FOR KEY SHARE` so a purge cannot remove it under the write; the
 *     type's field set must not hide it (400 `FIELD_HIDDEN`). A closed item may be given or cleared a goal, as its milestone may.
 *   - Audited `WORK_ITEM_GOAL_CHANGED` (the old and new goal ids); the
 *     watchers hear it as they hear a milestone change. The transition record
 *     does not watch it.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanReadGoals } from '@/app-layer/policies/pm/goal';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext } from '@/lib/pm/db-context';

import { auditWords } from './audit-words';
import { recordWorkItemEvent } from './automation-events';
import { ringWatchers } from './bells';
import { assertFieldWrite } from './field-set';
import { lockLinkableGoal } from './goal-shared';
import { getWorkItem } from './work-item';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

/**
 * What giving an item this goal, or none, refuses, read and never written;
 * answers the goal, held for the rest of the transaction. Whoever names one
 * has been asked `pm_goals.view`. Asked by the write, and by an agent's
 * proposal of one (6.2c).
 */
export async function assertGoalFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, goalId: string | null) {
    await assertFieldWrite(db, ctx, item, { goalId });
    return goalId ? lockLinkableGoal(db, ctx, goalId) : null;
}

/** Name the item's goal, or clear it (`null`). */
export async function setWorkItemGoal(ctx: RequestContext, id: string, input: { goalId: string | null }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    if (input.goalId) await assertCanReadGoals(ctx, 'Goal', input.goalId);
    await runInPmContext(ctx, (db) => setGoalInTx(db, ctx, id, input, expectedVersion));
    return getWorkItem(ctx, id);
}

/** The same write in the caller's transaction, which has asked the keys (an approved proposal, 6.2c). */
export async function setGoalInTx(db: PrismaTx, ctx: RequestContext, id: string, input: { goalId: string | null }, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await loadWritableItem(db, ctx, v, id);
    // The item, then the goal: the order a goal's purge takes them in.
    await WorkItemRepository.lockForWrite(db, ctx, [id]);
    const item = await loadWritableItem(db, ctx, v, id);
    if (item.goalId === input.goalId) return;
    const to = await assertGoalFits(db, ctx, item, input.goalId);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { goalId: to?.id ?? null });
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    const say = await auditWords(db, ctx, item.projectId);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_GOAL_CHANGED',
        entityType: 'WorkItem',
        entityId: id,
        details: to ? `Linked ${keyOf(item)} to goal ${say(to.title)}` : `Took ${keyOf(item)} off its goal`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['goalId'] },
        metadata: { fromGoalId: item.goalId, toGoalId: to?.id ?? null },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_GOAL_CHANGED', item, { fromGoalId: item.goalId, toGoalId: to?.id ?? null });
    ringWatchers(db, ctx, id, 'updated', to ? watchPhrase('goal', { name: to.title }) : watchPhrase('goalCleared'));
}
