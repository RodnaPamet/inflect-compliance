/**
 * The PM module's bulk acts on work items (Islestone module A2b; Islestone's
 * bulk verbs in `work-item.ts`, its 2.2 and 2.3 rules, same licensor):
 * delete, assign, set the state and set the due date of at most `BULK_MAX`
 * items.
 *
 * Every act locks the named items in id order in one statement BEFORE it
 * reads the rows it plans from (Islestone's decision 173), refuses the whole
 * act when one item is in an archived project, and answers each requested id
 * `ok` or `not_found` (a missing, deleted and invisible item alike). A state
 * change is all or nothing: one refusal names its item and refuses the act.
 */
import { randomUUID } from 'node:crypto';

import type { WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { checkWorkflowStateTransition, formatStateTransitionError, stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanAssignWorkItems, assertCanDeleteWorkItems, assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { lockedSubset } from '@/app-layer/repositories/pm/work-item-locks';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { dateChangePhrase, watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { isClosedCategory, type FieldValues } from '@/lib/pm/work-items/field-sets';

import { auditWordsByProject } from './audit-words';
import { recordWorkItemEvent } from './automation-events';
import { ringAssigned, ringDue, ringWatchers } from './bells';
import { syncCalendars } from './calendar-sync-enqueue';
import { checkWrite, loadFieldSets } from './field-set';
import { applyStateAudit, assertActiveMember } from './work-item';
import { assertReviewAllowsDone } from './work-item-review-defaults';
import { endOpenRoundsOnClose, withdrawNewAssigneeRows } from './work-item-review-engine';
import { assertProjectWritable, assertStartNotAfterDue, dateOnly, keyOf, parseDateOnly } from './work-item-shared';

/** At most this many items in one bulk act (Islestone's `BULK_MAX`). */
export const BULK_MAX = 100;

function bulkResults(requested: readonly string[], applied: ReadonlySet<string>) {
    return {
        count: applied.size,
        results: requested.map((id) => ({ id, status: applied.has(id) ? ('ok' as const) : ('not_found' as const) })),
    };
}

/** De-duplicate ids, keeping their order (a repeated id is one item). */
function uniqueIds(ids: readonly string[]): string[] {
    const out = [...new Set(ids)];
    if (out.length > BULK_MAX) throw badRequest(`At most ${BULK_MAX} work items at once.`, { reason: 'BULK_TOO_LARGE' });
    return out;
}

/** Bulk refusals name the item by its title. */
function stateRefusalPrefix(item: { title?: string | null }): string {
    const title = item.title?.trim();
    return title ? `Cannot change the state of "${title}": ` : 'Cannot change the state of a selected work item: ';
}

/**
 * A bulk write's field-set check (A10b; Islestone's decision 109): every item
 * against its own type's set in its own project, all or nothing, the refusal
 * naming the item. One read per project of the batch.
 */
async function assertBulkFieldWrite(
    db: PrismaTx,
    ctx: RequestContext,
    items: ReadonlyArray<{ number: number; typeId: string; projectId: string; stateCategory: WorkflowStateCategory; project: { keyPrefix: string } }>,
    named: FieldValues,
): Promise<void> {
    const byProject = new Map<string, Array<(typeof items)[number]>>();
    for (const item of items) byProject.set(item.projectId, [...(byProject.get(item.projectId) ?? []), item]);
    for (const [projectId, group] of byProject) {
        // guardrail-allow: n+1 — one field-set read per project of the batch (at most BULK_MAX items).
        const sets = await loadFieldSets(db, ctx, group.map((i) => i.typeId), projectId, null);
        for (const item of group) checkWrite(sets.get(item.typeId)!, named, { open: !isClosedCategory(item.stateCategory), subject: { kind: 'item', key: keyOf(item) } });
    }
}

export async function bulkDeleteWorkItems(ctx: RequestContext, workItemIds: readonly string[]) {
    await assertCanDeleteWorkItems(ctx);
    const ids = uniqueIds(workItemIds);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        // The requested items AND their sub-items, locked in id order in one
        // statement, then read: a sub-item can have a lower id than its
        // parent, so locking the roots first and the rest later would break
        // the order.
        const subtree = await WorkItemRepository.liveSubtree(db, ctx, ids);
        const locked = await WorkItemRepository.lockForWrite(db, ctx, [...ids, ...subtree.map((r) => r.id)]);
        const items = await WorkItemRepository.listByIds(db, ctx, v, lockedSubset(locked, ids));
        for (const item of items) assertProjectWritable(item.project);
        const roots = new Set(items.map((i) => i.id));
        // The live subtrees of the visible roots only, under one deletion.
        const rows = (await WorkItemRepository.liveSubtree(db, ctx, [...roots])).map((r) => r.id);
        const deletionId = randomUUID();
        // An open review round ends with its item (A13a).
        await endOpenRoundsOnClose(db, ctx, rows, 'ITEM_DELETED');
        const count = await WorkItemRepository.softDelete(db, ctx, lockedSubset(locked, rows), deletionId, new Date());
        syncCalendars(db, ctx, { workItemIds: rows });
        const wordsOf = await auditWordsByProject(db, ctx, items.map((i) => i.projectId));
        for (const item of items) {
            const say = wordsOf(item.projectId);
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_DELETED',
                entityType: 'WorkItem',
                entityId: item.id,
                details: `Deleted work item ${keyOf(item)}: ${say(item.title)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'deleted' },
                metadata: { key: keyOf(item), typeId: item.typeId, deletionId, bulk: true },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_DELETED', item, { deletionId }, `${item.id}:deleted:${deletionId}`);
        }
        return { ...bulkResults(ids, roots), deletionId, deletedRows: count };
    });
}

/** Assign many items to one member, or clear their assignee. */
export async function bulkAssignWorkItems(ctx: RequestContext, input: { workItemIds: readonly string[]; assigneeId: string | null }) {
    await assertCanAssignWorkItems(ctx);
    const ids = uniqueIds(input.workItemIds);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        // Locked in id order, then read: the plan and the audit "from" are the rows as they are now.
        const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
        const items = await WorkItemRepository.listByIds(db, ctx, v, locked);
        for (const item of items) assertProjectWritable(item.project);
        const changed = items.filter((i) => i.assigneeId !== input.assigneeId);
        await assertBulkFieldWrite(db, ctx, changed, { assigneeId: input.assigneeId });
        // The items' rows first, then the person's membership (a removal's order).
        if (input.assigneeId) await assertActiveMember(db, ctx, [...new Set(changed.map((i) => i.projectId))], input.assigneeId);
        await WorkItemRepository.bulkUpdate(db, ctx, v, lockedSubset(locked, changed.map((i) => i.id)), { assigneeId: input.assigneeId });
        for (const item of changed) {
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_ASSIGNED',
                entityType: 'WorkItem',
                entityId: item.id,
                details: `Assigned work item ${keyOf(item)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['assigneeId'] },
                metadata: { fromAssigneeId: item.assigneeId, toAssigneeId: input.assigneeId, bulk: true },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_ASSIGNED', item, { fromAssigneeId: item.assigneeId, toAssigneeId: input.assigneeId });
            ringAssigned(db, ctx, item.id, input.assigneeId);
            syncCalendars(db, ctx, { userIds: [item.assigneeId, input.assigneeId] });
            ringWatchers(db, ctx, item.id, 'assigned', watchPhrase(input.assigneeId ? 'assigneeChanged' : 'assigneeCleared'));
        }
        // A person never reviews their own work (A13a).
        await withdrawNewAssigneeRows(db, ctx, v, changed, input.assigneeId);
        return bulkResults(ids, new Set(items.map((i) => i.id)));
    });
}

/**
 * Set the state of many items: a `stateId` (every item must be of that
 * state's team) or a `stateCategory`, mapped per team to that team's default
 * state of the category. All or nothing; no-ops are skipped.
 */
export async function bulkSetWorkItemState(ctx: RequestContext, input: { workItemIds: readonly string[]; stateId?: string; stateCategory?: WorkflowStateCategory }) {
    await assertCanEditWorkItems(ctx);
    if (!input.stateId === !input.stateCategory) throw badRequest('Give either stateId or stateCategory.');
    const ids = uniqueIds(input.workItemIds);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        // Locked in id order, then read: each audit entry's "from" state is the state the item leaves.
        const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
        const items = await WorkItemRepository.listByIds(db, ctx, v, locked);
        for (const item of items) assertProjectWritable(item.project);
        const states = await TeamRepository.liveStatesOfTeams(db, ctx, [...new Set(items.map((i) => i.teamId))]);
        const byId = new Map(states.map((s) => [s.id, s]));
        let fixedTarget: (typeof states)[number] | undefined;
        if (input.stateId) {
            fixedTarget = byId.get(input.stateId) ?? (await TeamRepository.getState(db, ctx, input.stateId)) ?? undefined;
            if (!fixedTarget) throw notFound('Workflow state not found');
        }
        const planned: Array<{ item: (typeof items)[number]; from: (typeof states)[number]; to: (typeof states)[number] }> = [];
        for (const item of items) {
            // guardrail-allow: n+1 — only an item in an ARCHIVED state misses the batch read of live states.
            const from = byId.get(item.stateId) ?? (await TeamRepository.getState(db, ctx, item.stateId));
            let to = fixedTarget;
            if (!to) {
                const ofCategory = states.filter((s) => s.teamId === item.teamId && s.category === input.stateCategory);
                to = ofCategory.find((s) => s.isDefault) ?? ofCategory[0];
                if (!to) throw badRequest(`${stateRefusalPrefix(item)}its team has no live ${input.stateCategory} state.`, { reason: 'NO_STATE_OF_CATEGORY', workItemId: item.id });
            }
            const err = checkWorkflowStateTransition(from!, to);
            if (err?.kind === 'no_op') continue;
            if (err) throw badRequest(stateRefusalPrefix(item) + formatStateTransitionError(err), { reason: err.kind, workItemId: item.id });
            planned.push({ item, from: from!, to });
        }
        // The type may require its review to finish before Done (A13b): all or nothing.
        await assertReviewAllowsDone(db, ctx, planned.map((p) => ({ item: p.item, fromCategory: p.from.category, toCategory: p.to.category })));
        const now = new Date();
        for (const p of planned) {
            const effects = stateTransitionEffects(p.from.category, p.to.category, p.item, now);
            // guardrail-allow: n+1 — one write per planned item, each its own state and effects, all locked above.
            await WorkItemRepository.bulkUpdate(db, ctx, v, lockedSubset(locked, [p.item.id]), { stateId: p.to.id, stateCategory: p.to.category, ...effects });
            await applyStateAudit(db, ctx, p.item, p.from, p.to);
        }
        await endOpenRoundsOnClose(db, ctx, planned.filter((p) => isClosedCategory(p.to.category)).map((p) => p.item.id), 'ITEM_CLOSED', now);
        return bulkResults(ids, new Set(items.map((i) => i.id)));
    });
}

export async function bulkSetWorkItemDueDate(ctx: RequestContext, input: { workItemIds: readonly string[]; dueDate: string | null }) {
    await assertCanEditWorkItems(ctx);
    const ids = uniqueIds(input.workItemIds);
    const dueDate = parseDateOnly(input.dueDate);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
        const items = await WorkItemRepository.listByIds(db, ctx, v, locked);
        for (const item of items) assertProjectWritable(item.project);
        await assertBulkFieldWrite(db, ctx, items, { dueDate });
        const reversed = dueDate ? items.filter((i) => i.startDate && i.startDate.getTime() > dueDate.getTime()) : [];
        if (reversed.length > 0) assertStartNotAfterDue(reversed[0]!.startDate, dueDate, reversed.map((i) => i.id));
        await WorkItemRepository.bulkUpdate(db, ctx, v, lockedSubset(locked, items.map((i) => i.id)), { dueDate });
        for (const item of items) {
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_UPDATED',
                entityType: 'WorkItem',
                entityId: item.id,
                details: `Changed the due date of ${keyOf(item)}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['dueDate'] },
                metadata: { changedFields: ['dueDate'], bulk: true },
            });
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_UPDATED', item, { changed: ['dueDate'] });
            if (dateOnly(item.dueDate) === input.dueDate) continue;
            ringWatchers(db, ctx, item.id, 'updated', dateChangePhrase({ dueDate: input.dueDate })!);
            ringDue(db, ctx, item.id, dueDate);
            syncCalendars(db, ctx, { userIds: [item.assigneeId] });
        }
        return bulkResults(ids, new Set(items.map((i) => i.id)));
    });
}
