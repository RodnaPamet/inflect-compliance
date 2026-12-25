/**
 * MODULE ACCESS-CHANGE HOOKS (Islestone module A25; Islestone's `access`
 * notices, its owner decision 360).
 *
 * A module may hold a person's connection open for as long as their browser
 * does: PM's change-notice streams and its page editor. Each re-reads what
 * the person may do on its own clock (within a minute), and this tells it to
 * do so NOW: Platform calls `announceAccessChange` after it has committed a
 * change to a member's role, module role or membership, and
 * `announceSessionsRevoked` after it has revoked a person's sessions.
 *
 * A hint, never the control: it carries ids only, it grants and refuses
 * nothing, and a change nobody announced (SCIM, a directory sync, an access
 * review, a custom role's own edit, a withdrawn module) is caught by the
 * module's own re-check. So it never throws into the change it follows, and
 * callers await it only so that it has run before the request ends.
 *
 * Each module's hook is loaded when it is first needed: the callers include
 * the sign-in path, which must not load a module's code. The registry is
 * exhaustive over the granted modules, as the member-removal hooks are.
 * Server-only.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import { logger } from '@/lib/observability/logger';

export interface AccessChangeHook {
    /** These people's access to this workspace changed. */
    accessChanged(tenantId: string, userIds: readonly string[]): Promise<void>;
    /** These people's sign-in sessions were revoked, in every workspace they belong to. */
    sessionsRevoked(userIds: readonly string[]): Promise<void>;
    /**
     * These people were signed out of everything: by themselves, by an
     * administrator, or with everybody of a workspace, `onlyIn` (null: in every
     * workspace they belong to). Beside `sessionsRevoked`, which follows every
     * revocation, "sign out my other sessions" and a changed password included.
     */
    signedOutEverywhere?(userIds: readonly string[], onlyIn: string | null): Promise<void>;
}

const HOOKS: Readonly<Record<GrantedModuleId, (() => Promise<AccessChangeHook>) | null>> = {
    CRM: null,
    ERP: null,
    PM: async () => (await import('@/lib/modules/pm/access-changes')).pmAccessChangeHook,
};

async function tellEach(tell: (hook: AccessChangeHook) => Promise<void>): Promise<void> {
    for (const [module, load] of Object.entries(HOOKS)) {
        if (!load) continue;
        try {
            await tell(await load());
        } catch (err) {
            logger.warn("a module was not told of an access change; its own re-check catches up", {
                component: 'module-access-changes',
                module,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
}

/** After the commit of a change to what these members may do in this workspace. Never throws. */
export async function announceAccessChange(tenantId: string, userIds: readonly string[]): Promise<void> {
    if (userIds.length > 0) await tellEach((hook) => hook.accessChanged(tenantId, userIds));
}

/** After these people's sessions were revoked. Never throws. */
export async function announceSessionsRevoked(userIds: readonly string[]): Promise<void> {
    if (userIds.length > 0) await tellEach((hook) => hook.sessionsRevoked(userIds));
}

/** After these people were signed out of everything, in the workspace `onlyIn` or wherever they belong. Never throws. */
export async function announceSignedOutEverywhere(userIds: readonly string[], onlyIn: string | null): Promise<void> {
    if (userIds.length > 0) await tellEach(async (hook) => hook.signedOutEverywhere?.(userIds, onlyIn));
}
