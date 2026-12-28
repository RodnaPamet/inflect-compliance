/**
 * MODULE MEMBER-REMOVAL HOOKS (the Islestone module map, section 3, "Reaching
 * Platform tables"; pull request P8).
 *
 * A module's tables can name a member through keys that refuse the
 * membership's delete (Islestone's assignee, waiting on, a person field, a
 * lead, a review step's reviewer, a template's assignee: RESTRICT or no key at
 * all). Platform's `removeTenantMember` knows none of them, so each module
 * registers a hook here, and the removal runs it inside its own transaction:
 *
 *   1. `lockTenantOwners`, then the guards (who may remove whom);
 *   2. every module's `beforeMembershipLock` (Islestone's first pass of
 *      `clearRowsNamingMember`);
 *   3. the membership row locked `FOR UPDATE` (`lockMembershipForRemoval`);
 *   4. every module's `afterMembershipLock` (the second pass: a writer that
 *      read the person `FOR KEY SHARE` before the lock has committed, and one
 *      that comes later waits and finds the person gone);
 *   5. the membership deleted;
 *   6. once that has committed, the work each pass left for then (what it
 *      answers: an `AfterRemovalWork`), then every module's `afterCommit` (whom
 *      the module tells about it). The removal stands whatever comes of it.
 *
 * A hook runs whether or not the workspace still holds its module: withdrawing
 * a module leaves its rows, and they still name the person. A hook that throws
 * rolls the whole removal back.
 *
 * Only removal has hooks. A deactivation keeps the membership, and Islestone's
 * own deactivation clears nothing (it keeps every row naming the person, as
 * inflect's does), so it needs no hook point. The person's module role is a
 * Platform row, and ends with the membership either way
 * (`membership-standing.ts`).
 *
 * Server-only: a hook takes the removal's transaction. The registry is
 * exhaustive over the granted modules, so a module added to the gate states
 * here whether it has one.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import type { RequestContext } from '../types';
import { pmMemberRemovalHook } from '@/lib/modules/pm/member-removal';

/** The membership being removed. */
export interface RemovedMember {
    readonly tenantId: string;
    readonly userId: string;
    readonly membershipId: string;
}

/** What a pass leaves for after the removal's commit: never run when the removal rolls back. */
export type AfterRemovalWork = () => Promise<void>;

export interface MemberRemovalHook {
    /** Before the membership row is locked: the first pass. */
    beforeMembershipLock?(db: PrismaTx, ctx: RequestContext, member: RemovedMember): Promise<AfterRemovalWork | void>;
    /** After the membership row is locked, before its delete: the second pass. */
    afterMembershipLock?(db: PrismaTx, ctx: RequestContext, member: RemovedMember): Promise<AfterRemovalWork | void>;
    /** After the removal's commit: what the module tells others. A failure is logged and changes nothing. */
    afterCommit?(ctx: RequestContext, member: RemovedMember): Promise<void>;
}

/**
 * Each granted module's hook, or `null` where none of its tables names a
 * member. PM's arrived with its work core (A1): `pm."WorkItem"`'s assignee,
 * cleared with Islestone's lock order.
 */
export const MEMBER_REMOVAL_HOOKS: Readonly<Record<GrantedModuleId, MemberRemovalHook | null>> = {
    CRM: null,
    ERP: null,
    PM: pmMemberRemovalHook,
};

/** The registered hooks, in the gate's order. */
export function memberRemovalHooks(): MemberRemovalHook[] {
    return Object.values(MEMBER_REMOVAL_HOOKS).filter((h): h is MemberRemovalHook => h !== null);
}

/** Lock the membership row for the rest of the removal's transaction. */
export async function lockMembershipForRemoval(db: PrismaTx, member: RemovedMember): Promise<void> {
    // `$executeRawUnsafe` with bound values, as `lockTenantOwners` takes its lock.
    await db.$executeRawUnsafe(
        'SELECT 1 FROM "TenantMembership" WHERE "id" = $1 AND "tenantId" = $2 FOR UPDATE',
        member.membershipId,
        member.tenantId,
    );
}

/**
 * Steps 2 to 4 above, in order. `hooks` is the registry's unless a test names
 * others. Answers what the passes left for after the commit, in the order they
 * ran, for `runAfterMemberRemoved`.
 */
export async function runMemberRemovalHooks(
    db: PrismaTx,
    ctx: RequestContext,
    member: RemovedMember,
    hooks: readonly MemberRemovalHook[] = memberRemovalHooks(),
): Promise<AfterRemovalWork[]> {
    const left: Array<AfterRemovalWork | void> = [];
    for (const hook of hooks) left.push(await hook.beforeMembershipLock?.(db, ctx, member));
    await lockMembershipForRemoval(db, member);
    for (const hook of hooks) left.push(await hook.afterMembershipLock?.(db, ctx, member));
    return left.filter((work) => work !== undefined);
}

/** Step 6 above. Never throws: the member is gone. */
export async function runAfterMemberRemoved(
    ctx: RequestContext,
    member: RemovedMember,
    left: readonly AfterRemovalWork[],
    hooks: readonly MemberRemovalHook[] = memberRemovalHooks(),
): Promise<void> {
    for (const work of [...left, ...hooks.map((hook) => async () => hook.afterCommit?.(ctx, member))]) {
        try {
            await work();
        } catch (err) {
            logger.warn('a module could not tell others that a member was removed', { component: 'member-removal', err: err instanceof Error ? err : new Error(String(err)) });
        }
    }
}
