/**
 * Labels on one PM work item (Islestone module A2b; Islestone's
 * `work-item-collab.ts`, "Labels on an item", same licensor): add, remove,
 * and replace as a whole. A label must be live, not being deleted, and the
 * workspace's or the item's team's. Each change increases the item's version
 * once and writes one audit entry naming what was added and removed. The
 * item's type may require labels or hide them (A10b).
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { recordWorkItemEvent, type AutomationItemRef } from './automation-events';
import { assertFieldWrite } from './field-set';
import { assertLabelsUsable, getWorkItem } from './work-item';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

async function auditLabels(db: PrismaTx, ctx: RequestContext, item: Parameters<typeof keyOf>[0] & AutomationItemRef, details: string, added: string[], removed: string[]) {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_LABELS_CHANGED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `${details} ${keyOf(item)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['labels'] },
        metadata: { added, removed },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_LABELS_CHANGED', item, { added, removed });
}

export async function addWorkItemLabels(ctx: RequestContext, workItemId: string, labelIds: readonly string[]) {
    await assertCanEditWorkItems(ctx, workItemId);
    const ids = [...new Set(labelIds)];
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        // The item's row first, as every write of one item's labels does.
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, v, workItemId);
        await assertFieldWrite(db, ctx, item, { labelIds: ids });
        await assertLabelsUsable(db, ctx, ids, item.teamId);
        const result = await LabelRepository.attach(db, ctx, workItemId, ids);
        if (result.count > 0) {
            await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, undefined, {});
            await auditLabels(db, ctx, item, 'Labelled', ids, []);
        }
        return LabelRepository.listForItem(db, ctx, workItemId);
    });
}

export async function removeWorkItemLabel(ctx: RequestContext, workItemId: string, labelId: string) {
    await assertCanEditWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadWritableItem(db, ctx, v, workItemId);
        const result = await LabelRepository.detach(db, ctx, workItemId, [labelId]);
        if (result.count === 0) throw notFound('Label not on this work item');
        // The last label of an open item whose type requires labels stays (the detach rolls back).
        const left = await LabelRepository.listForItem(db, ctx, workItemId);
        if (left.length === 0) await assertFieldWrite(db, ctx, item, { labelIds: [] });
        await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, undefined, {});
        await auditLabels(db, ctx, item, 'Removed a label from', [], [labelId]);
        return left;
    });
}

/**
 * What giving an item the labels `next` in place of `current` refuses, read and
 * never written: a label it may not carry (one it carries already may stay), and
 * the last one of a type that requires labels. Answers what is added and taken
 * off. Asked by the write, and by an agent's proposal of one (6.2c).
 */
export async function assertLabelsFit(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, current: readonly string[], next: readonly string[]) {
    const added = next.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !next.includes(id));
    if (added.length === 0 && removed.length === 0) return { added, removed };
    await assertFieldWrite(db, ctx, item, { labelIds: next });
    if (added.length > 0) await assertLabelsUsable(db, ctx, added, item.teamId);
    return { added, removed };
}

/**
 * Replace an item's labels with `labelIds`: added and removed in one
 * transaction under the same rules as one at a time, one version, one audit
 * entry. A single-field change: `If-Match` optional, its version checked when
 * named. The same set writes nothing.
 */
export async function setWorkItemLabels(ctx: RequestContext, workItemId: string, labelIds: readonly string[], expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, (db) => setLabelsInTx(db, ctx, workItemId, labelIds, expectedVersion));
    return getWorkItem(ctx, workItemId);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setLabelsInTx(db: PrismaTx, ctx: RequestContext, workItemId: string, labelIds: readonly string[], expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
    const item = await loadWritableItem(db, ctx, v, workItemId);
    const current = (await LabelRepository.listForItem(db, ctx, workItemId)).map((l) => l.labelId);
    const { added, removed } = await assertLabelsFit(db, ctx, item, current, [...new Set(labelIds)]);
    if (added.length === 0 && removed.length === 0) {
        if (expectedVersion !== undefined && expectedVersion !== item.version) await throwWriteConflict(db, ctx, v, workItemId);
        return;
    }
    // The version first: its WHERE is the version check.
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, workItemId, expectedVersion, {});
    if (count === 0) await throwWriteConflict(db, ctx, v, workItemId);
    if (removed.length > 0) await LabelRepository.detach(db, ctx, workItemId, removed);
    if (added.length > 0) await LabelRepository.attach(db, ctx, workItemId, added);
    await auditLabels(db, ctx, item, 'Changed the labels of', added, removed);
}
