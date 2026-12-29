/**
 * What a change of "Waiting on" leaves behind (Islestone modules A10a and 8.4h): its entry
 * in the audit log, which the item's Activity reads, and the event that rules and webhooks
 * hear. One place for whoever changes it: a person, and a review round as it opens and ends.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

import { recordWorkItemEvent } from './automation-events';
import { keyOf } from './work-item-shared';

/** One of the two, or neither. */
export interface WaitsOn {
    userId: string | null;
    firmId: string | null;
}

/** `item` as it was before the change. People and firms by id: a firm's name is encrypted where it is kept. */
export async function recordWaitingOn(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, to: WaitsOn, reason?: string): Promise<void> {
    const change = { fromUserId: item.waitingOnUserId, toUserId: to.userId, fromFirmId: item.waitingOnFirmId, toFirmId: to.firmId };
    const changedFields = [...(change.fromUserId === change.toUserId ? [] : ['waitingOnUserId']), ...(change.fromFirmId === change.toFirmId ? [] : ['waitingOnFirmId'])];
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_WAITING_ON_CHANGED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Changed who ${keyOf(item)} waits on`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields, ...(reason ? { summary: reason } : {}) },
        metadata: { ...change, ...(reason ? { reason } : {}) },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_WAITING_ON_CHANGED', item, change);
}
