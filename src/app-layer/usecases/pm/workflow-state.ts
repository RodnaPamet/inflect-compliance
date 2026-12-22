/**
 * A PM team's workflow states (Islestone module A2; Islestone's
 * `workflow-state.ts`, same licensor).
 *
 *   - A state's category is fixed at creation (the trigger
 *     `pm.workflow_state_category_immutable` refuses a change from any writer).
 *   - A team keeps exactly one live default, and at least one live DONE and
 *     one live CANCELLED state: archiving or deleting the last one of either
 *     is refused, and the default cannot be archived or deleted.
 *   - A state with items is deleted only with a target state of the same
 *     team, and its items move there in the same transaction (lock the state
 *     row, then count; the RESTRICT key is the backstop).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { isClosedCategory, stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { recordWorkItemEvent } from './automation-events';
import { placeAmong, type Position } from './placement';
import { assertReviewAllowsDoneInState } from './work-item-review-defaults';
import { endOpenRoundsInState } from './work-item-review-engine';

const MUST_KEEP: readonly WorkflowStateCategory[] = ['DONE', 'CANCELLED'];

export async function listWorkflowStates(ctx: RequestContext, teamId: string, opts: { includeArchived?: boolean } = {}) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        if (!(await TeamRepository.getById(db, ctx, teamId))) throw notFound('Team not found');
        return TeamRepository.listStates(db, ctx, teamId, opts);
    });
}

/** Resolve a placement among a team's states; the end when none is given. */
async function stateSortKeyFor(db: PrismaTx, ctx: RequestContext, teamId: string, position: Position | undefined, selfId?: string): Promise<string> {
    const states = (await TeamRepository.listStates(db, ctx, teamId, { includeArchived: true })).filter((s) => s.id !== selfId);
    return placeAmong(states, position ?? {}, 'The position names a state of another team.');
}

export async function createWorkflowState(
    ctx: RequestContext,
    teamId: string,
    input: { name: string; category: WorkflowStateCategory; isDefault?: boolean; position?: Position },
) {
    await assertCanManageWorkConfig(ctx);
    const name = sanitizePlainText(input.name).trim();
    if (!name) throw badRequest('A state needs a name.');
    return runInPmContext(ctx, async (db) => {
        if (!(await TeamRepository.getById(db, ctx, teamId))) throw notFound('Team not found');
        const sortKey = await stateSortKeyFor(db, ctx, teamId, input.position);
        if (input.isDefault) await TeamRepository.clearDefault(db, ctx, teamId);
        const state = await TeamRepository.createState(db, ctx, { teamId, name, category: input.category, sortKey, isDefault: input.isDefault === true });
        await logEvent(db, ctx, {
            action: 'WORKFLOW_STATE_CREATED',
            entityType: 'WorkflowState',
            entityId: state.id,
            details: `Created workflow state ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkflowState', operation: 'created' },
            metadata: { teamId, category: input.category, isDefault: state.isDefault },
        });
        return state;
    });
}

export async function updateWorkflowState(
    ctx: RequestContext,
    teamId: string,
    stateId: string,
    input: { name?: string; isDefault?: true; archived?: boolean; position?: Position },
) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const state = await TeamRepository.getState(db, ctx, stateId);
        if (!state || state.teamId !== teamId) throw notFound('Workflow state not found');
        const data: { name?: string; sortKey?: string; isDefault?: boolean; archivedAt?: Date | null } = {};
        const changed: string[] = [];

        if (input.name !== undefined) {
            data.name = sanitizePlainText(input.name).trim();
            if (!data.name) throw badRequest('A state needs a name.');
            changed.push('name');
        }
        if (input.position) {
            data.sortKey = await stateSortKeyFor(db, ctx, state.teamId, input.position, state.id);
            changed.push('sortKey');
        }
        if (input.archived === true && !state.archivedAt) {
            if (state.isDefault) {
                throw new ConflictError('The default state cannot be archived. Choose another default first.', { reason: 'STATE_IS_DEFAULT' });
            }
            if (MUST_KEEP.includes(state.category) && (await TeamRepository.countLiveStatesOfCategory(db, ctx, state.teamId, state.category)) <= 1) {
                throw new ConflictError(`A team keeps at least one live ${state.category} state.`, { reason: 'LAST_STATE_OF_CATEGORY' });
            }
            data.archivedAt = new Date();
            changed.push('archivedAt');
        } else if (input.archived === false && state.archivedAt) {
            data.archivedAt = null;
            changed.push('archivedAt');
        }
        if (input.isDefault === true && !state.isDefault) {
            if (state.archivedAt && data.archivedAt !== null) {
                throw new ConflictError('An archived state cannot be the default.', { reason: 'STATE_ARCHIVED' });
            }
            await TeamRepository.clearDefault(db, ctx, state.teamId);
            data.isDefault = true;
            changed.push('isDefault');
        }
        if (changed.length === 0) return state;

        await TeamRepository.updateState(db, ctx, stateId, data);
        await logEvent(db, ctx, {
            action: 'WORKFLOW_STATE_UPDATED',
            entityType: 'WorkflowState',
            entityId: stateId,
            details: `Updated workflow state ${state.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkflowState', operation: 'updated', changedFields: changed },
        });
        return TeamRepository.getState(db, ctx, stateId);
    });
}

/**
 * Delete a state of `teamId` (a state of another team is a 404). When items are in it, `moveToStateId` names a live state of
 * the same team and every item moves there in this transaction, with the
 * lifecycle timestamps a move between those categories writes.
 */
export async function deleteWorkflowState(ctx: RequestContext, teamId: string, stateId: string, input: { moveToStateId?: string } = {}) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        if (!(await TeamRepository.lockState(db, ctx, stateId))) throw notFound('Workflow state not found');
        const state = (await TeamRepository.getState(db, ctx, stateId))!;
        if (state.teamId !== teamId) throw notFound('Workflow state not found');
        if (state.isDefault) {
            throw new ConflictError('The default state cannot be deleted. Choose another default first.', { reason: 'STATE_IS_DEFAULT' });
        }
        if (MUST_KEEP.includes(state.category) && !state.archivedAt) {
            if ((await TeamRepository.countLiveStatesOfCategory(db, ctx, state.teamId, state.category)) <= 1) {
                throw new ConflictError(`A team keeps at least one live ${state.category} state.`, { reason: 'LAST_STATE_OF_CATEGORY' });
            }
        }
        const itemCount = await TeamRepository.countItemsInState(db, ctx, stateId);
        let moved = 0;
        if (itemCount > 0) {
            if (!input.moveToStateId) {
                throw new ConflictError('This state has work items. Name the state to move them to.', { reason: 'STATE_HAS_WORK_ITEMS', itemCount });
            }
            const target = await TeamRepository.getState(db, ctx, input.moveToStateId);
            if (!target || target.teamId !== state.teamId || target.archivedAt || target.id === state.id) {
                throw badRequest('The target state must be another live state of the same team.');
            }
            moved = await moveItemsBetweenStates(db, ctx, state, target);
        }
        await TeamRepository.deleteState(db, ctx, stateId);
        await logEvent(db, ctx, {
            action: 'WORKFLOW_STATE_DELETED',
            entityType: 'WorkflowState',
            entityId: stateId,
            details: `Deleted workflow state ${state.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkflowState', operation: 'deleted' },
            metadata: { movedItems: moved, moveToStateId: input.moveToStateId ?? null },
        });
        return { deleted: true, movedItems: moved };
    });
}

async function moveItemsBetweenStates(
    db: PrismaTx,
    ctx: RequestContext,
    from: { id: string; category: WorkflowStateCategory },
    to: { id: string; category: WorkflowStateCategory },
): Promise<number> {
    const now = new Date();
    // Every row in the state, locked in id order before anything is written.
    const locked = await WorkItemRepository.lockInState(db, ctx, from.id);
    // Their types may require their review to finish before Done (A13b).
    await assertReviewAllowsDoneInState(db, ctx, from, to);
    // Closing the items ends their open review rounds, read while they are still in this state (A13a).
    if (isClosedCategory(to.category) && !isClosedCategory(from.category)) await endOpenRoundsInState(db, ctx, from.id, now);
    // `startedAt` is set only where none is (the first move into STARTED).
    const { startedAt: _first, ...effects } = stateTransitionEffects(from.category, to.category, { startedAt: now }, now);
    void _first;
    // The live items as they are before the move, each its own automation event
    // (A35a): the audit trail has the state's one entry. Every project's items:
    // who deletes a state moves them all.
    const live = await WorkItemRepository.listByIds(db, ctx, { kind: 'ALL' }, locked);
    const moved = await TeamRepository.moveItemsToState(db, ctx, from.id, { id: to.id, category: to.category }, effects, to.category === 'STARTED' ? now : null, locked);
    for (const item of live) {
        recordWorkItemEvent(db, ctx, 'WORK_ITEM_STATE_CHANGED', item, { fromStateId: from.id, toStateId: to.id, fromCategory: from.category, toCategory: to.category });
    }
    return moved;
}
