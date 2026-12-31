/**
 * Moving the PM module's work items (Islestone module A2b; Islestone's
 * `work-item-moves.ts`, its 2.2 and 2.3 rules, same licensor): reorder, a
 * board drop, re-parent, and a move to another project (which may be another
 * team's). Each verb is one transaction.
 *
 *   - A reorder writes one `sortKey` between the two neighbours and does not
 *     increase the version (order belongs to the list).
 *   - A re-parent takes the graph lock FIRST, then refuses a parent in another
 *     project, the item itself or one of its descendants (a cycle), and a
 *     depth past five levels counting the moved subtree's own height.
 *   - A move to another project is refused for a sub-item on its own. It
 *     moves the item's whole live subtree in one transaction: each row gets a
 *     new number from the destination's sequence and keeps its old key as an
 *     alias; the conditional update refuses a concurrent move. To another
 *     team's project, each item's state maps to the destination team's
 *     default state of the same category, and the old team's labels go.
 *   - A board drop changes the state and the place in ONE transaction; the
 *     state half is versioned (`If-Match` optional), the place is not.
 *   - The order across kinds is Islestone's: the graph lock, then the
 *     projects' sequence rows in id order, then the item rows in id order.
 *
 * A re-parent and a move are automation events (A35a).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { moveModuleProposals } from '@/app-layer/usecases/module-agent-proposals';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { checkWorkflowStateTransition, formatStateTransitionError, isClosedCategory, stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanCreateWorkItem, assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { ProjectHoldingsRepository } from '@/app-layer/repositories/pm/ProjectHoldingsRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { recordWorkItemEvent } from './automation-events';
import { ringWatchers } from './bells';
import { syncCalendars } from './calendar-sync-enqueue';
import { moveKnowledgeOf } from './knowledge-records';
import { askWhoSees, holdBothEnds, settleArrival } from './project-crossing';
import { takeOutsidersOffItems } from './project-outsiders';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { applyStateAudit, assertParentAllowed, getWorkItem, sortKeyForPosition } from './work-item';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { assertReviewAllowsDone } from './work-item-review-defaults';
import { endOpenRoundsOnClose } from './work-item-review-engine';
import { assertProjectWritable, keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

export interface Position {
    afterId?: string;
    beforeId?: string;
}

const placingAt = (position: Position | undefined): position is Position => !!(position && (position.afterId || position.beforeId));

/**
 * The project of a visible item, read before a placement queues; `null` when
 * it is not visible, and the write's own transaction then answers the 404.
 */
async function projectOfItem(ctx: RequestContext, id: string): Promise<string | null> {
    return runInPmReadContext(ctx, async (db) => (await WorkItemRepository.findVisible(db, ctx, await visibleProjects(ctx, db), id))?.projectId ?? null);
}

/** Run a placement in its project's queue, or directly when the item is not visible. */
async function inPlacementQueue<T>(ctx: RequestContext, id: string, fn: () => Promise<T>): Promise<T> {
    const projectId = await projectOfItem(ctx, id);
    return projectId ? inProjectSequenceQueue(ctx.tenantId, projectId, fn) : fn();
}

async function auditReorder(db: PrismaTx, ctx: RequestContext, item: Parameters<typeof keyOf>[0] & { id: string }, position: Position) {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_REORDERED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Reordered ${keyOf(item)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['sortKey'] },
        metadata: { afterId: position.afterId ?? null, beforeId: position.beforeId ?? null },
    });
}

export async function reorderWorkItem(ctx: RequestContext, id: string, position: Position) {
    await assertCanEditWorkItems(ctx, id);
    if (!placingAt(position)) throw badRequest('Give afterId or beforeId.');
    await inPlacementQueue(ctx, id, () =>
        runInPmContext(ctx, async (db) => {
            const v = await visibleProjects(ctx, db);
            const item = await loadWritableItem(db, ctx, v, id);
            // Placements in one project are serialised on its key sequence row.
            await ProjectRepository.lockSequences(db, ctx, [item.projectId]);
            const sortKey = await sortKeyForPosition(db, ctx, item.projectId, position, id);
            await WorkItemRepository.setSortKey(db, ctx, v, item.projectId, id, sortKey);
            await auditReorder(db, ctx, item, position);
        }),
    );
    return getWorkItem(ctx, id);
}

/**
 * A board drop: move the item to `stateId` (a state of its team; a refusal
 * names the reason) and, when a `position` is given, between the neighbours
 * it names. A drop into the item's own column is a plain reorder.
 */
export async function moveWorkItemOnBoard(ctx: RequestContext, id: string, input: { stateId: string; position?: Position }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    const placing = placingAt(input.position);
    const write = () =>
        runInPmContext(ctx, async (db) => {
            const v = await visibleProjects(ctx, db);
            const item = await loadWritableItem(db, ctx, v, id);
            // The sequence row BEFORE the item's row (the order: graph,
            // sequences, items), or a drop that changes the state would hold
            // the item and wait on the sequence a reorder of it holds.
            if (placing) await ProjectRepository.lockSequences(db, ctx, [item.projectId]);
            if (item.stateId !== input.stateId) {
                const [from, to] = await Promise.all([TeamRepository.getState(db, ctx, item.stateId), TeamRepository.getState(db, ctx, input.stateId)]);
                if (!to) throw notFound('Workflow state not found');
                const err = checkWorkflowStateTransition(from!, to);
                if (err) throw badRequest(formatStateTransitionError(err), { reason: err.kind });
                // The type may require its review to finish before Done (A13b).
                await assertReviewAllowsDone(db, ctx, [{ item, fromCategory: from!.category, toCategory: to.category }]);
                const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, {
                    stateId: to.id,
                    stateCategory: to.category,
                    ...stateTransitionEffects(from!.category, to.category, item),
                });
                if (count === 0) await throwWriteConflict(db, ctx, v, id);
                await applyStateAudit(db, ctx, item, from!, to);
                if (isClosedCategory(to.category)) await endOpenRoundsOnClose(db, ctx, [id], 'ITEM_CLOSED');
            }
            if (placing && input.position) {
                await WorkItemRepository.setSortKey(db, ctx, v, item.projectId, id, await sortKeyForPosition(db, ctx, item.projectId, input.position, id));
                await auditReorder(db, ctx, item, input.position);
            }
        });
    // A drop that places the item waits in its project's queue.
    if (placing) await inPlacementQueue(ctx, id, write);
    else await write();
    return getWorkItem(ctx, id);
}

export async function reparentWorkItem(ctx: RequestContext, id: string, input: { parentId: string | null; position?: Position }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    // The workspace's graph turn before the transaction.
    await inWorkItemGraphQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            // FIRST: the graph lock, before any row read.
            await lockWorkItemGraph(db, ctx.tenantId);
            const v = await visibleProjects(ctx, db);
            const item = await loadWritableItem(db, ctx, v, id);
            if (item.parentId === input.parentId) return;
            const placing = placingAt(input.position);
            // The sequence row before the item's row.
            if (placing) await ProjectRepository.lockSequences(db, ctx, [item.projectId]);
            if (input.parentId) {
                const height = await WorkItemRepository.subtreeHeight(db, ctx, id);
                await assertParentAllowed(db, ctx, v, input.parentId, { id, projectId: item.projectId, subtreeHeight: height });
            }
            const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { parentId: input.parentId });
            if (count === 0) await throwWriteConflict(db, ctx, v, id);
            if (placing && input.position) {
                await WorkItemRepository.setSortKey(db, ctx, v, item.projectId, id, await sortKeyForPosition(db, ctx, item.projectId, input.position, id));
            }
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_REPARENTED',
                entityType: 'WorkItem',
                entityId: id,
                details: `Moved ${keyOf(item)} ${input.parentId ? 'under another work item' : 'to the top level'}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['parentId'] },
                metadata: { fromParentId: item.parentId, toParentId: input.parentId },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_MOVED', item, { fromProjectId: item.projectId, toProjectId: item.projectId });
            ringWatchers(db, ctx, id, 'updated', watchPhrase(input.parentId ? 'nested' : 'unnested'));
        }),
    );
    return getWorkItem(ctx, id);
}

export async function moveWorkItemToProject(ctx: RequestContext, id: string, input: { projectId: string; position?: Position; confirmWhoSees?: boolean }) {
    await assertCanEditWorkItems(ctx, id);
    // The destination receives new items: its create gate applies too.
    await assertCanCreateWorkItem(ctx);
    // The workspace's graph turn before the transaction. A move also takes
    // both projects' sequence rows, after the graph lock; it does not queue on
    // them, being the only graph write running in the workspace.
    const outcome = await inWorkItemGraphQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            await lockWorkItemGraph(db, ctx.tenantId);
            const v = await visibleProjects(ctx, db);
            const item = await loadWritableItem(db, ctx, v, id);
            if (item.parentId) throw new ConflictError('A sub-item moves to another project only with its parent.', { reason: 'SUB_ITEM_MOVE_REFUSED' });
            if (item.projectId === input.projectId) throw badRequest('The work item is already in that project.', { reason: 'SAME_PROJECT' });
            const dest = await ProjectRepository.getVisible(db, ctx, v, input.projectId);
            if (!dest) throw notFound('Project not found');
            assertProjectWritable(dest);
            await ProjectRepository.lockSequences(db, ctx, [item.projectId, dest.id]);
            // 8.4d: who sees either project stands still until this commits, and the mover still sees both.
            const crossing = { from: item.projectId, to: dest.id };
            const sees = await holdBothEnds(db, ctx, crossing);
            if (!seesProject(sees, item.projectId)) throw notFound('Work item not found');
            if (!seesProject(sees, dest.id)) throw notFound('Project not found');

            const subtree = await WorkItemRepository.liveSubtree(db, ctx, [id]);
            const depthOf = new Map(subtree.map((r) => [r.id, r.depth]));
            // The whole subtree locked in id order, after the graph lock and the
            // sequence rows, before its rows are read and moved.
            const locked = await WorkItemRepository.lockForWrite(db, ctx, subtree.map((r) => r.id));
            const rows = (await WorkItemRepository.listByIds(db, ctx, v, locked)).sort(
                (a, b) => (depthOf.get(a.id) ?? 0) - (depthOf.get(b.id) ?? 0) || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0),
            );
            // The people in its custom fields are not said: the move empties those fields of everybody (below).
            await askWhoSees(db, ctx, crossing, input.confirmWhoSees, async () => (await ProjectHoldingsRepository.heldOn(db, ctx, locked)).filter((h) => h.as !== 'PERSON_FIELD'));

            const crossTeam = dest.teamId !== item.teamId;
            const stateFor = new Map<WorkflowStateCategory, { id: string; category: WorkflowStateCategory }>();
            if (crossTeam) {
                const destStates = await TeamRepository.liveStatesOfTeams(db, ctx, [dest.teamId]);
                for (const category of new Set(rows.map((r) => r.stateCategory))) {
                    const ofCategory = destStates.filter((s) => s.category === category);
                    const target = ofCategory.find((s) => s.isDefault) ?? ofCategory[0];
                    if (!target) throw new ConflictError(`The destination team has no live ${category} state.`, { reason: 'NO_STATE_OF_CATEGORY', category });
                    stateFor.set(category, target);
                }
            }

            // A5a: a value's keys carry the item's project (`ON UPDATE NO ACTION`), so
            // the moved items' custom-field values go first: fields are a project's own.
            const clearedCustomFieldValues = await CustomFieldRepository.deleteValuesOfItems(db, ctx, rows.map((r) => r.id));
            const first = await ProjectRepository.claimNumbers(db, ctx, dest.id, rows.length);
            const rootKey = await sortKeyForPosition(db, ctx, dest.id, input.position);
            const stateRemapped: Array<{ id: string; fromStateId: string; toStateId: string }> = [];
            const aliases: Array<{ projectId: string; number: number; workItemId: string }> = [];
            let n = first;
            for (const row of rows) {
                const target = crossTeam ? stateFor.get(row.stateCategory)! : { id: row.stateId, category: row.stateCategory };
                if (crossTeam) stateRemapped.push({ id: row.id, fromStateId: row.stateId, toStateId: target.id });
                // guardrail-allow: n+1 — one conditional write per row of the locked subtree, each claiming its own number.
                const count = await WorkItemRepository.moveRow(db, ctx, locked, row.id, item.projectId, {
                    projectId: dest.id,
                    teamId: dest.teamId,
                    number: n,
                    stateId: target.id,
                    stateCategory: target.category,
                    // A6a: a cycle is its team's; a move to another team leaves it (the composite key would refuse it).
                    ...(crossTeam ? { cycleId: null } : {}),
                    // A7a: a milestone is its project's, and the item leaves the project.
                    milestoneId: null,
                    ...(row.id === id ? { sortKey: rootKey } : {}),
                });
                if (count === 0) throw new ConflictError('The work item was moved by someone else.', { reason: 'CONCURRENT_MOVE' });
                aliases.push({ projectId: item.projectId, number: row.number, workItemId: row.id });
                n += 1;
            }
            await WorkItemRepository.createAliases(db, ctx, aliases);
            await moveKnowledgeOf(db, ctx, { workItemIds: rows.map((r) => r.id) }, dest.id);
            await moveModuleProposals(db, ctx, 'PM', rows.map((r) => r.id), dest.id);
            if (crossTeam) await LabelRepository.detachTeamLabels(db, ctx, rows.map((r) => r.id), item.teamId);
            await takeOutsidersOffItems(db, ctx, dest.id, locked);
            await settleArrival(db, ctx, dest.id);

            const fromKey = keyOf(item);
            const toKey = formatKey(dest.keyPrefix, first);
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_MOVED',
                entityType: 'WorkItem',
                entityId: id,
                details: `Moved ${fromKey} to ${toKey}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['projectId'] },
                metadata: { fromProjectId: item.projectId, toProjectId: dest.id, fromKey, toKey, movedCount: rows.length, stateRemapped, clearedCustomFieldValues },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_MOVED', { id, projectId: dest.id, teamId: dest.teamId }, { fromProjectId: item.projectId, toProjectId: dest.id }, `${id}:moved:${toKey}`);
            ringWatchers(db, ctx, id, 'updated', watchPhrase('moved', { from: fromKey, to: toKey }));
            syncCalendars(db, ctx, { workItemIds: rows.map((r) => r.id) });
            return { fromKey, toKey, movedCount: rows.length };
        }),
    );
    return { ...outcome, item: await getWorkItem(ctx, id) };
}
