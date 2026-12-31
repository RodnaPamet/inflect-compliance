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
 *   2. every module's rows that name the person, held (`rowsNaming`), nothing
 *      written yet;
 *   3. the membership row locked `FOR UPDATE` (`lockMembershipForRemoval`): a
 *      writer that read the person `FOR KEY SHARE` before it has committed, and
 *      one that comes later waits and finds the person gone;
 *   4. those rows read again. One that such a writer has just made theirs is not
 *      held, so everything is let go and 2 and 3 begin again (issue #6908);
 *   5. every module's `afterMembershipLock`: its rows cleared;
 *   6. the membership deleted;
 *   7. once that has committed, the work the clearing left for then (what it
 *      answers: an `AfterRemovalWork`), then every module's `afterCommit` (whom
 *      the module tells about it). The removal stands whatever comes of it.
 *
 * ONE LOCK ORDER: THE ROWS, THEN THE MEMBERSHIP. A writer holds the row it
 * changes when it asks for the person's membership, so a removal that asked for
 * a row while it held the membership would wait for that writer and be waited
 * for: PostgreSQL ends one of the two (40P01). The savepoint of step 2 is what
 * lets the membership go again.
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

/** What the clearing leaves for after the removal's commit: never run when the removal rolls back. */
export type AfterRemovalWork = () => Promise<void>;

export interface MemberRemovalHook {
    /**
     * The module's rows that name the person and that a writer may hold while it asks for
     * the membership, each by an id. With `lock` they are held as well, in the module's own
     * lock order. Writes nothing, an audit entry included: it may run more than once.
     */
    rowsNaming?(db: PrismaTx, ctx: RequestContext, member: RemovedMember, lock: boolean): Promise<readonly string[]>;
    /** Once those rows and the membership are held, before its delete: the module's rows are cleared. */
    afterMembershipLock?(db: PrismaTx, ctx: RequestContext, member: RemovedMember): Promise<AfterRemovalWork | void>;
    /** After the removal's commit: what the module tells others. A failure is logged and changes nothing. */
    afterCommit?(ctx: RequestContext, member: RemovedMember): Promise<void>;
}

/**
 * Each granted module's hook, or `null` where none of its tables names a
 * member. PM's arrived with its work core (A1): `pm."WorkItem"`'s assignee.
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
 * How often the rows are looked for anew. Every time but the first, somebody named
 * the person in the moment between; a workspace where that goes on is not kept from
 * removing them, so the last time what is new is asked for with the membership held.
 */
const LOOKS = 5;

/** Steps 2 to 4 above: every row that names the person held, then their membership. */
async function holdRowsAndMembership(db: PrismaTx, ctx: RequestContext, member: RemovedMember, hooks: readonly MemberRemovalHook[]): Promise<void> {
    const rowsNaming = async (lock: boolean): Promise<string[]> => {
        const ids: string[] = [];
        for (const hook of hooks) ids.push(...((await hook.rowsNaming?.(db, ctx, member, lock)) ?? []));
        return ids;
    };
    await db.$executeRawUnsafe('SAVEPOINT member_removal');
    for (let look = 1; ; look += 1) {
        const held = new Set(await rowsNaming(true));
        await lockMembershipForRemoval(db, member);
        if ((await rowsNaming(false)).every((id) => held.has(id))) break;
        if (look === LOOKS) {
            await rowsNaming(true);
            break;
        }
        await db.$executeRawUnsafe('ROLLBACK TO SAVEPOINT member_removal');
    }
    await db.$executeRawUnsafe('RELEASE SAVEPOINT member_removal');
}

/**
 * Steps 2 to 5 above, in order. `hooks` is the registry's unless a test names
 * others. Answers what the clearing left for after the commit, in the order it
 * ran, for `runAfterMemberRemoved`.
 */
export async function runMemberRemovalHooks(
    db: PrismaTx,
    ctx: RequestContext,
    member: RemovedMember,
    hooks: readonly MemberRemovalHook[] = memberRemovalHooks(),
): Promise<AfterRemovalWork[]> {
    const left: Array<AfterRemovalWork | void> = [];
    await holdRowsAndMembership(db, ctx, member, hooks);
    for (const hook of hooks) left.push(await hook.afterMembershipLock?.(db, ctx, member));
    return left.filter((work) => work !== undefined);
}

/** Step 7 above. Never throws: the member is gone. */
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
