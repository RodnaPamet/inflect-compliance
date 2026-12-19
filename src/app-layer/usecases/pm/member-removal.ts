/**
 * The PM module's member-removal hook (Islestone module A1; the module map,
 * section 3, "Reaching Platform tables"; Platform's
 * `src/app-layer/usecases/member-removal-hooks.ts`).
 *
 * `pm."WorkItem"."assigneeId"` names a member through a RESTRICT key, so a
 * member assigned any item could not be removed. Platform's
 * `removeTenantMember` runs this hook in its own transaction, twice: before
 * it locks the membership and after (Islestone's `clearRowsNamingMember`,
 * issue #113, owner decision 280). Each pass locks the items assigned to the
 * person in id order, unassigns them, each version increased, and writes one
 * audit entry by count, never a title.
 *
 * Later areas add the other columns that name a member (waiting on, person
 * values, a template's assignee, a goal's lead, a reviewer) to these passes,
 * as Islestone's `clearRowsNamingMember` does.
 *
 * The rows are reached whether or not the workspace still holds PM, because
 * the key refuses the delete either way: the module's row policy
 * (`module_visibility`) reads `app.held_modules`, so each pass adds `PM` to
 * the transaction's setting for its own statements and puts it back after.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import type { MemberRemovalHook, RemovedMember } from '@/app-layer/usecases/member-removal-hooks';
import { WorkItemMemberRepository } from '@/app-layer/repositories/pm/WorkItemMemberRepository';
import type { PrismaTx } from '@/lib/db-context';

/** Run `fn` with `PM` in the transaction's held modules, then restore them. */
async function withPmRowsVisible<T>(db: PrismaTx, fn: () => Promise<T>): Promise<T> {
    const [{ held }] = await db.$queryRaw<Array<{ held: string | null }>>`
        SELECT current_setting('app.held_modules', true) AS held`;
    const before = held ?? '';
    const listed = before.split(',').filter((m) => m !== '');
    if (listed.includes('PM')) return fn();
    await db.$executeRaw`SELECT set_config('app.held_modules', ${[...listed, 'PM'].join(',')}, true)`;
    try {
        return await fn();
    } finally {
        await db.$executeRaw`SELECT set_config('app.held_modules', ${before}, true)`;
    }
}

/** One pass: lock the person's items in id order, then unassign them. */
export async function clearPmRowsNamingMember(
    db: PrismaTx,
    ctx: RequestContext,
    member: RemovedMember,
    pass: 1 | 2,
): Promise<{ unassigned: number }> {
    const unassigned = await withPmRowsVisible(db, async () => {
        await WorkItemMemberRepository.lockItemsAssignedTo(db, member.tenantId, member.userId);
        return WorkItemMemberRepository.unassignAll(db, member.tenantId, member.userId);
    });
    if (unassigned > 0) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEMS_UNASSIGNED_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: member.membershipId,
            details: `Unassigned ${unassigned} work item(s) before removing a member`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItem',
                operation: 'updated',
                changedFields: ['assigneeId'],
            },
            // The person, by id only (#5950).
            metadata: { targetUserId: member.userId, unassignedCount: unassigned, ...(pass === 2 ? { afterMembershipLock: true } : {}) },
        });
    }
    return { unassigned };
}

export const pmMemberRemovalHook: MemberRemovalHook = {
    beforeMembershipLock: async (db, ctx, member) => {
        await clearPmRowsNamingMember(db, ctx, member, 1);
    },
    afterMembershipLock: async (db, ctx, member) => {
        await clearPmRowsNamingMember(db, ctx, member, 2);
    },
};
