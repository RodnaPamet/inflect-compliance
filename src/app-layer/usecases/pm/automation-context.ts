/**
 * Whom an automation rule's execution acts as (Islestone module A35b;
 * Islestone's `automation/automation-context.ts`, sub-phase 5.1a, same
 * licensor; its owner decision 617 and ADR 0019).
 *
 * Every execution acts as the workspace's system user, never as a person: a
 * rule goes on working when whoever made it leaves or loses a role, because
 * nothing in it depended on them. One action is the exception, and says so where
 * it is saved: an agent needs somebody's rights, so a rule that hands its item to
 * one names the person who last saved it (`asksAsUserId`, 6.3d), and is held once
 * they may not ask it any more. Those rights are the agent's session's, never
 * the execution's. What an execution may do is held down instead:
 *
 *   - its keys are its action's, the two reads every action needs and what its
 *     conditions name (`action-keys.ts`), and no other, never the whole set a
 *     job's context holds. The same keys are asked of the person who saves the
 *     rule, so a rule never lends its maker's keys to somebody without them;
 *   - its role in the module is MEMBER, who sees every live project and
 *     administers nothing; the rule's own project is what narrows it;
 *   - it is not a person (`isPersonContext`), so what only a person may do
 *     (answer a review, record time, choose an answer) refuses it, and nobody
 *     it names in a text is mentioned;
 *   - the mark (`pmAutomation`) says so on every audit entry and event.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import type { PmAutomationMark, RequestContext } from '@/app-layer/types';
import type { PermissionSet } from '@/lib/permissions';
import type { AutomationKey } from '@/lib/pm/automation/action-keys';
import { runInPmReadContext } from '@/lib/pm/db-context';

/** `base`'s domains and actions with exactly `keys` held. */
export function permissionsHolding(base: PermissionSet, keys: readonly AutomationKey[]): PermissionSet {
    const domains = Object.entries(base as unknown as Record<string, Record<string, boolean>>);
    const none: Record<string, Record<string, boolean>> = Object.fromEntries(domains.map(([domain, actions]) => [domain, Object.fromEntries(Object.keys(actions).map((action) => [action, false]))]));
    for (const [domain, action] of keys) {
        const actions = none[domain];
        if (actions && action in actions) actions[action] = true;
    }
    return none as unknown as PermissionSet;
}

async function narrowed(tenantId: string, tenantSlug: string | undefined, requestId: string | undefined, keys: readonly AutomationKey[], writes: boolean): Promise<RequestContext> {
    const base = await buildTenantSystemJobContext({ tenantId, tenantSlug, job: 'pm-automation', requestId });
    return {
        ...base,
        role: 'EDITOR',
        moduleRoles: { ...base.moduleRoles, PM: 'MEMBER' },
        permissions: { canRead: true, canWrite: writes, canAdmin: false, canAudit: false, canExport: false },
        appPermissions: permissionsHolding(base.appPermissions, keys),
    };
}

/**
 * The context the engine reads and keeps its ledger with: the system user,
 * holding no key at all. It names the workspace's slug, which the module's
 * gate asks of the release flag: a job's context has none of its own.
 */
export async function automationEngineContext(tenantId: string): Promise<RequestContext> {
    const nameless = await narrowed(tenantId, undefined, undefined, [], false);
    const tenant = await runInPmReadContext(nameless, (db) => db.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } }));
    return { ...nameless, tenantSlug: tenant?.slug };
}

/** The context one execution acts with, in `engine`'s workspace: `keys` and the mark. */
export async function automationContext(engine: Pick<RequestContext, 'tenantId' | 'tenantSlug'>, keys: readonly AutomationKey[], mark: PmAutomationMark): Promise<RequestContext> {
    return { ...(await narrowed(engine.tenantId, engine.tenantSlug, `pm-automation-${mark.executionId}`, keys, true)), pmAutomation: mark };
}
