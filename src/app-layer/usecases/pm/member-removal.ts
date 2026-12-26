/**
 * The PM module's member-removal hook (Islestone module A1; the module map,
 * section 3, "Reaching Platform tables"; Platform's
 * `src/app-layer/usecases/member-removal-hooks.ts`).
 *
 * `pm."WorkItem"."assigneeId"` names a member through a RESTRICT key, so a
 * member assigned any item could not be removed. Platform's
 * `removeTenantMember` runs this hook in its own transaction, twice: before
 * it locks the membership and after (Islestone's `clearRowsNamingMember`,
 * issue #113, owner decision 280). Each pass locks the items that name the
 * person in id order, unassigns them, each version increased, and writes one
 * audit entry by count, never a title.
 *
 * Since A7c each pass also clears an item template's assignee (no key).
 *
 * Since A5a each pass also clears the person values of custom fields naming
 * the member (`CustomFieldValue.userId`, a NO ACTION key), after the same
 * lock (Islestone's `clearPersonValuesInTx`). Since A10a it also clears the
 * items that wait on the member. Since A13a it also withdraws the member from
 * every review that still asks them, never deleting a row, and decides each
 * open step they were on again: a step left with nobody stays open, flagged,
 * never completed. Since A16 it also takes the
 * member off the goals and initiatives they lead (RESTRICT keys), deleted ones
 * included, each audited and its version increased. Later areas add the other
 * columns that name a member to these passes, as Islestone's
 * `clearRowsNamingMember` does.
 *
 * Since A19d the second pass also stops and records the member's running timer
 * (after the membership's lock, so one started between the passes is stopped
 * too); their time entries stay. Since A23b it also deletes their personal
 * dashboards; their shared ones stay. Since A18a it also ends their calendar
 * connections: torn down where a teardown can still run, deleted with their
 * tokens where it cannot. Since A33b it also takes their name off the checklist
 * sign-offs they have not given; one they gave stays. Since A39d it also removes
 * the import sources they connected, their credentials destroyed. Since 6.3a it
 * also ends the agent sessions they started: an agent works under the authority
 * of whoever handed it the item. Since 7.4b it also takes their name off the
 * status reports they were named to write; the reports stay. Since 8.4b it also
 * takes them out of the projects they were put in, so that somebody who comes back
 * does not find a private project open to them.
 *
 * Since A35c, once the removal has committed, those who manage automation rules
 * are told that whoever made some of them left: the rules act as the workspace's
 * system user and go on, so somebody should look at them.
 *
 * The removal's transaction is Platform's, so each pass binds the module's
 * collector to it for its own part (`runPmPartOfTransaction`): a round that
 * leaving completes is recorded for the automation rules, as any round is, and
 * the next step's reviewers, or the owners of a finished round or of a step
 * nobody is left to answer, are rung once the removal has committed.
 *
 * The rows are reached whether or not the workspace still holds PM, because
 * the key refuses the delete either way: the module's row policy
 * (`module_visibility`) reads `app.held_modules`, so each pass adds `PM` to
 * the transaction's setting for its own statements and puts it back after.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import type { MemberRemovalHook, RemovedMember } from '@/app-layer/usecases/member-removal-hooks';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { InitiativeRepository } from '@/app-layer/repositories/pm/InitiativeRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemMemberRepository } from '@/app-layer/repositories/pm/WorkItemMemberRepository';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext, runPmPartOfTransaction } from '@/lib/pm/db-context';

import { tellRuleAuthorLeft, tellSignOffsWithoutSigner } from './bells';
import { clearSignOffsOfRemovedMemberInTx } from './checklist-record';
import { deletePersonalDashboardsOfRemovedMember } from './dashboard';
import { endDelegateSessionsOfRemovedMemberInTx } from './delegate';
import { endCalendarOfRemovedMemberInTx } from './calendar-sync-state';
import { removeImportSourcesOfRemovedMemberInTx } from './import-source';
import { clearStatusReportsOfRemovedMemberInTx } from './status-report-definition';
import { stopTimerOfRemovedMemberInTx } from './time-entry';
import { withdrawReviewerRowsOfUser } from './work-item-review-engine';

/** The rules counted when whoever made them leaves (Islestone's `liveCreatedBy`). */
const AUTHOR_RULES_READ = 50;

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

/** One pass: lock the person's items in id order, then unassign them and clear their person values. */
export async function clearPmRowsNamingMember(
    db: PrismaTx,
    ctx: RequestContext,
    member: RemovedMember,
    pass: 1 | 2,
): Promise<{ unassigned: number; waitingOnCleared: number; personValuesCleared: number; templatesCleared: number; reviewsWithdrawn: number; leadsCleared: number }> {
    const { unassigned, waitingOnCleared, personValuesCleared, templatesCleared, reviewsWithdrawn, ledGoals, ledInitiatives } = await withPmRowsVisible(db, async () => {
        const asked = await ReviewRepository.pendingRowsOf(db, ctx, member.userId);
        await WorkItemMemberRepository.lockItemsNamingMember(db, member.tenantId, member.userId, asked.map((r) => r.workItemId));
        return {
            unassigned: await WorkItemMemberRepository.unassignAll(db, member.tenantId, member.userId),
            waitingOnCleared: await WorkItemMemberRepository.clearWaitingOnAll(db, member.tenantId, member.userId),
            personValuesCleared: await WorkItemMemberRepository.clearPersonValues(db, member.tenantId, member.userId),
            // A7c: an item template's assignee (no key), cleared in both passes.
            templatesCleared: await WorkItemMemberRepository.clearTemplateAssignee(db, member.tenantId, member.userId),
            // After the unassign, so a step it decides reads the item's assignee as it now is.
            reviewsWithdrawn: await withdrawReviewerRowsOfUser(db, ctx, member.userId),
            // A16: the goals and initiatives they lead lose their Lead (Islestone's decision 209).
            ledGoals: await GoalRepository.clearLead(db, member, member.userId),
            ledInitiatives: await InitiativeRepository.clearLead(db, member, member.userId),
        };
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
    if (waitingOnCleared > 0) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEMS_WAITING_ON_CLEARED_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: member.membershipId,
            details: `Cleared who ${waitingOnCleared} work item(s) wait on before removing a member`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItem',
                operation: 'updated',
                changedFields: ['waitingOnUserId'],
            },
            // The person, by id only (#5950).
            metadata: { targetUserId: member.userId, itemCount: waitingOnCleared, ...(pass === 2 ? { afterMembershipLock: true } : {}) },
        });
    }
    if (personValuesCleared > 0) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_PERSON_VALUES_CLEARED_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: member.membershipId,
            details: `Cleared person values on ${personValuesCleared} work item(s) before removing a member`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItem',
                operation: 'updated',
                changedFields: ['customFields'],
            },
            // The person, by id only (#5950).
            metadata: { targetUserId: member.userId, itemCount: personValuesCleared, ...(pass === 2 ? { afterMembershipLock: true } : {}) },
        });
    }
    if (templatesCleared > 0) {
        await logEvent(db, ctx, {
            action: 'ITEM_TEMPLATES_CLEARED_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: member.membershipId,
            details: `Cleared the assignee of ${templatesCleared} item template(s) before removing a member`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItemTemplate',
                operation: 'updated',
                changedFields: ['assigneeId'],
            },
            // The person, by id only (#5950).
            metadata: { targetUserId: member.userId, templateCount: templatesCleared, ...(pass === 2 ? { afterMembershipLock: true } : {}) },
        });
    }
    if (reviewsWithdrawn > 0) {
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEWERS_WITHDRAWN_ON_MEMBER_REMOVAL',
            entityType: 'TenantMembership',
            entityId: member.membershipId,
            details: `Withdrew ${reviewsWithdrawn} pending review(s) before removing a member`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'WorkItemReviewer',
                operation: 'updated',
                changedFields: ['withdrawnAt'],
            },
            // The person, by id only (#5950).
            metadata: { targetUserId: member.userId, withdrawnCount: reviewsWithdrawn, ...(pass === 2 ? { afterMembershipLock: true } : {}) },
        });
    }
    // A lead cleared from a goal or an initiative is that row's own entry, as a change of its lead is.
    // The person, by id only (#5950).
    const leadMetadata = { reason: 'member_removed', fromLeadUserId: member.userId, toLeadUserId: null, ...(pass === 2 ? { afterMembershipLock: true } : {}) };
    for (const goal of ledGoals) {
        // guardrail-allow: n+1 — one audit entry per goal they led (bounded by GOALS_LIST_TAKE).
        await logEvent(db, ctx, {
            action: 'GOAL_UPDATED',
            entityType: 'Goal',
            entityId: goal.id,
            details: `Cleared the lead of goal ${goal.title} before removing a member`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Goal', operation: 'updated', changedFields: ['leadUserId'] },
            metadata: leadMetadata,
        });
    }
    for (const initiative of ledInitiatives) {
        // guardrail-allow: n+1 — one audit entry per initiative they led (bounded by INITIATIVES_LIST_TAKE).
        await logEvent(db, ctx, {
            action: 'INITIATIVE_UPDATED',
            entityType: 'Initiative',
            entityId: initiative.id,
            details: `Cleared the lead of initiative ${initiative.name} before removing a member`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Initiative', operation: 'updated', changedFields: ['leadUserId'] },
            metadata: leadMetadata,
        });
    }
    return { unassigned, waitingOnCleared, personValuesCleared, templatesCleared, reviewsWithdrawn, leadsCleared: ledGoals.length + ledInitiatives.length };
}

/** 8.4b: the projects they were put in, one entry by count; which they were stays unsaid, as a private project's name would. */
async function takeOutOfProjects(db: PrismaTx, ctx: RequestContext, member: RemovedMember): Promise<void> {
    const count = await ProjectAccessRepository.takeOutOfAll(db, member.tenantId, member.userId);
    if (count === 0) return;
    await logEvent(db, ctx, {
        action: 'PROJECT_MEMBERS_REMOVED_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: member.membershipId,
        details: `Took a removed member out of ${count} project(s)`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectMember', operation: 'deleted' },
        // The person, by id only (#5950).
        metadata: { targetUserId: member.userId, projectCount: count },
    });
}

export const pmMemberRemovalHook: MemberRemovalHook = {
    beforeMembershipLock: (db, ctx, member) =>
        runPmPartOfTransaction(db, ctx, async () => {
            await clearPmRowsNamingMember(db, ctx, member, 1);
        }),
    afterMembershipLock: (db, ctx, member) =>
        runPmPartOfTransaction(db, ctx, async () => {
            await clearPmRowsNamingMember(db, ctx, member, 2);
            await withPmRowsVisible(db, async () => {
                await stopTimerOfRemovedMemberInTx(db, ctx, member.userId);
                await deletePersonalDashboardsOfRemovedMember(db, ctx, member.membershipId, member.userId);
                await endCalendarOfRemovedMemberInTx(db, ctx, member);
                await clearSignOffsOfRemovedMemberInTx(db, ctx, member.membershipId, member.userId);
                await removeImportSourcesOfRemovedMemberInTx(db, ctx, member);
                await clearStatusReportsOfRemovedMemberInTx(db, ctx, member);
                await takeOutOfProjects(db, ctx, member);
                // 6.3a, last: nothing after it locks a work item, whose row comes before its session's.
                await endDelegateSessionsOfRemovedMemberInTx(db, ctx, member);
            });
        }),
    // A workspace that no longer holds the module reads no rule and no sign-off here, and tells nobody.
    afterCommit: async (ctx, member) => {
        await runInPmContext(ctx, async (db) => {
            await tellRuleAuthorLeft(db, ctx, member.userId, await AutomationRuleRepository.liveMadeBy(db, ctx, member.userId, AUTHOR_RULES_READ));
            await tellSignOffsWithoutSigner(db, ctx);
        });
    },
};
