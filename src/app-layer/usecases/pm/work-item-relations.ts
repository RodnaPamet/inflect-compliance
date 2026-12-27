/**
 * Relations between the PM module's work items (Islestone module A2b;
 * Islestone's `work-item-relations.ts`, its 2.1 and 2.2 rules, same licensor).
 *
 *   - BLOCKS is directed and refused when it would close a cycle: a recursive
 *     `UNION` query over every BLOCKS edge (edges to deleted items included),
 *     run after taking the workspace's graph lock FIRST, so two concurrent
 *     inserts cannot each pass the check and together close a cycle.
 *   - RELATES is symmetric and stored once with `fromId < toId` (a CHECK holds
 *     it too).
 *   - DUPLICATES points from the duplicate to the original: an item
 *     duplicates at most one item, the original may not itself be a
 *     duplicate, and nothing may duplicate an item that is one (no chains).
 *     Marking a duplicate moves the item to its team's CANCELLED state.
 *   - No relation is made to or from a deleted item (or one in a deleted or
 *     invisible project), and removal is scoped to the item that owns the
 *     relation.
 *   - Self-relations are a 400, and a repeat of an existing relation a 409,
 *     checked in either direction for BLOCKS.
 */
import type { WorkItemRelationType } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { recordWorkItemEvent } from './automation-events';
import { applyStateAudit } from './work-item';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { endOpenRoundsOnClose } from './work-item-review-engine';
import { keyOf, loadVisibleItem, loadWritableItem } from './work-item-shared';

export async function listWorkItemRelations(ctx: RequestContext, workItemId: string) {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await loadVisibleItem(db, ctx, v, workItemId);
        const { outgoing, incoming } = await WorkItemRelationRepository.listForItem(db, ctx, workItemId);
        const otherIds = [...outgoing.map((r) => r.toId), ...incoming.map((r) => r.fromId)];
        const visible = await WorkItemRelationRepository.visibleIds(db, ctx, v, otherIds);
        // An end the reader may not see (deleted, in a deleted or invisible
        // project) is returned as `{ id, hidden: true }`, with no title.
        const end = (other: { id: string; number: number; title: string; stateCategory: string; project: { keyPrefix: string } }) =>
            visible.has(other.id)
                ? { id: other.id, key: formatKey(other.project.keyPrefix, other.number), title: other.title, stateCategory: other.stateCategory, hidden: false }
                : { id: other.id, hidden: true };
        return {
            outgoing: outgoing.map((r) => ({ id: r.id, type: r.type, createdAt: r.createdAt, item: end(r.to) })),
            incoming: incoming.map((r) => ({ id: r.id, type: r.type, createdAt: r.createdAt, item: end(r.from) })),
        };
    });
}

/** Move a newly marked duplicate to its team's CANCELLED default, unless it is closed already. */
async function markDuplicateCancelled(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, item: WorkItemGateRow) {
    if (item.stateCategory === 'DONE' || item.stateCategory === 'CANCELLED') return;
    const [from, to] = await Promise.all([TeamRepository.getState(db, ctx, item.stateId), TeamRepository.defaultStateOfCategory(db, ctx, item.teamId, 'CANCELLED')]);
    if (!to) throw new ConflictError('The team has no live CANCELLED state.', { reason: 'NO_CANCELLED_STATE' });
    await WorkItemRepository.updateVersioned(db, ctx, v, item.id, undefined, {
        stateId: to.id,
        stateCategory: to.category,
        ...stateTransitionEffects(from!.category, to.category, item),
    });
    await applyStateAudit(db, ctx, item, from!, to);
    await endOpenRoundsOnClose(db, ctx, [item.id], 'ITEM_CLOSED');
}

/**
 * A relation an import writes from a Jira link (A39d; Islestone's decision 726),
 * in the import's transaction, which holds the graph lock already: Blocks and
 * Relates only, a dependency cycle refused as a person's is, audited on both
 * items, and no automation event (an import is silent). `existed` when the two
 * items already hold the relation: it is recorded, not written again.
 */
export async function addImportedRelationInTx(db: PrismaTx, ctx: RequestContext, input: { type: 'BLOCKS' | 'RELATES'; fromId: string; toId: string }, importId: string): Promise<{ id: string; existed: boolean }> {
    await assertCanEditWorkItems(ctx, input.fromId);
    let { fromId, toId } = input;
    if (fromId === toId) throw badRequest('A work item cannot be related to itself.', { reason: 'SELF_RELATION' });
    if (input.type === 'RELATES' && !(fromId < toId)) [fromId, toId] = [toId, fromId];
    const found = await WorkItemRelationRepository.find(db, ctx, input.type, fromId, toId);
    if (found) return { id: found.id, existed: true };
    if (input.type === 'BLOCKS' && (await WorkItemRelationRepository.blocksPathExists(db, ctx, toId, fromId))) {
        throw new ConflictError('That relation would create a dependency cycle.', { reason: 'RELATION_WOULD_CYCLE' });
    }
    const relation = await WorkItemRelationRepository.create(db, ctx, { type: input.type, fromId, toId });
    for (const [self, other] of [
        [fromId, toId],
        [toId, fromId],
    ] as const) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_RELATION_ADDED',
            entityType: 'WorkItem',
            entityId: self,
            details: `Related two work items (${input.type}) from an import`,
            detailsJson: { category: 'relationship', operation: 'linked', sourceEntity: 'WorkItem', sourceId: fromId, targetEntity: 'WorkItem', targetId: toId, relation: input.type, via: 'import' },
            metadata: { relationId: relation.id, otherId: other, importId },
        });
    }
    return { id: relation.id, existed: false };
}

/**
 * The relation made and told of in a caller's transaction, which holds the
 * graph lock and has read both items as the caller may use them: a person's own,
 * and each link of an approved plan (7.1a). Every rule of a relation is asked
 * here, but not the one that marking a duplicate cancels it.
 */
export async function relateWorkItemsInTx(db: PrismaTx, ctx: RequestContext, type: WorkItemRelationType, from: WorkItemGateRow, to: WorkItemGateRow) {
    let fromId = from.id;
    let toId = to.id;
    if (type === 'RELATES' && !(fromId < toId)) [fromId, toId] = [toId, fromId];

    if (await WorkItemRelationRepository.find(db, ctx, type, fromId, toId)) {
        throw new ConflictError('These work items already have that relation.', { reason: 'RELATION_EXISTS' });
    }
    if (type === 'BLOCKS') {
        if (await WorkItemRelationRepository.find(db, ctx, 'BLOCKS', toId, fromId)) {
            throw new ConflictError('The other work item already blocks this one.', { reason: 'RELATION_EXISTS' });
        }
        if (await WorkItemRelationRepository.blocksPathExists(db, ctx, toId, fromId)) {
            throw new ConflictError('That relation would create a dependency cycle.', { reason: 'RELATION_WOULD_CYCLE' });
        }
    }
    if (type === 'DUPLICATES') {
        if (await WorkItemRelationRepository.duplicateOf(db, ctx, fromId)) {
            throw new ConflictError('This work item is already marked as a duplicate.', { reason: 'ALREADY_DUPLICATE' });
        }
        if (await WorkItemRelationRepository.duplicateOf(db, ctx, toId)) {
            throw new ConflictError('The original is itself a duplicate; point at its original instead.', { reason: 'TARGET_IS_DUPLICATE' });
        }
        if (await WorkItemRelationRepository.isDuplicated(db, ctx, fromId)) {
            throw new ConflictError('Other work items duplicate this one; it cannot become a duplicate.', { reason: 'DUPLICATE_CHAIN' });
        }
    }

    const relation = await WorkItemRelationRepository.create(db, ctx, { type, fromId, toId });
    for (const [self, other] of [
        [from, to],
        [to, from],
    ] as const) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_RELATION_ADDED',
            entityType: 'WorkItem',
            entityId: self.id,
            details: `Related ${keyOf(self)} and ${keyOf(other)} (${type})`,
            detailsJson: {
                category: 'relationship',
                operation: 'linked',
                sourceEntity: 'WorkItem',
                sourceId: relation.fromId,
                targetEntity: 'WorkItem',
                targetId: relation.toId,
                relation: type,
            },
            metadata: { relationId: relation.id, otherId: other.id },
        });
        recordWorkItemEvent(db, ctx, 'WORK_ITEM_RELATION_ADDED', self, { relationType: type, otherItemId: other.id }, `${self.id}:relation:${relation.id}:added`);
    }
    return relation;
}

export async function addWorkItemRelation(ctx: RequestContext, workItemId: string, input: { type: WorkItemRelationType; toId: string }) {
    await assertCanEditWorkItems(ctx, workItemId);
    if (input.toId === workItemId) throw badRequest('A work item cannot be related to itself.', { reason: 'SELF_RELATION' });
    // The workspace's graph turn before the transaction.
    return inWorkItemGraphQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            // FIRST, before any row read: the graph lock.
            await lockWorkItemGraph(db, ctx.tenantId);
            const v = await visibleProjects(ctx, db);
            const from = await loadWritableItem(db, ctx, v, workItemId);
            const to = await WorkItemRepository.findVisible(db, ctx, v, input.toId);
            if (!to) throw notFound('Related work item not found');
            const relation = await relateWorkItemsInTx(db, ctx, input.type, from, to);
            if (input.type === 'DUPLICATES') await markDuplicateCancelled(db, ctx, v, from);
            return relation;
        }),
    );
}

export async function removeWorkItemRelation(ctx: RequestContext, workItemId: string, relationId: string) {
    await assertCanEditWorkItems(ctx, workItemId);
    // The workspace's graph turn before the transaction.
    return inWorkItemGraphQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            await lockWorkItemGraph(db, ctx.tenantId);
            const v = await visibleProjects(ctx, db);
            const item = await loadWritableItem(db, ctx, v, workItemId);
            const relation = await WorkItemRelationRepository.getForItem(db, ctx, workItemId, relationId);
            if (!relation) throw notFound('Relation not found');
            await WorkItemRelationRepository.delete(db, ctx, relation);
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_RELATION_REMOVED',
                entityType: 'WorkItem',
                entityId: workItemId,
                details: `Removed a ${relation.type} relation from ${keyOf(item)}`,
                detailsJson: {
                    category: 'relationship',
                    operation: 'unlinked',
                    sourceEntity: 'WorkItem',
                    sourceId: relation.fromId,
                    targetEntity: 'WorkItem',
                    targetId: relation.toId,
                    relation: relation.type,
                },
                metadata: { relationId },
            });
            const otherItemId = relation.fromId === workItemId ? relation.toId : relation.fromId;
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_RELATION_REMOVED', item, { relationType: relation.type, otherItemId }, `${workItemId}:relation:${relation.id}:removed`);
            return { deleted: true };
        }),
    );
}
