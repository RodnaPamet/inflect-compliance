/**
 * MODULE TENANT-PURGE HOOKS (Islestone module A31a).
 *
 * `purgeSoftDeletedTenants` deletes a workspace's rows, table by table. A
 * module's rows can name bytes held outside the database (PM's files, in
 * Platform's object store), and those must not outlive the rows: once the rows
 * are gone nothing names the bytes. So a module that holds any registers a hook
 * here, and the purge runs it for each workspace, never on a dry run:
 *
 *   1. `beforePurge`, before the rows' transaction: the last read of what only
 *      the rows name;
 *   2. the rows' transaction, which leaves the tables a hook DRAINS
 *      (`drains`) alone: a trigger writes one row there for each deleted file;
 *   3. `afterPurge`, once that has committed: the bytes, then those rows.
 *
 * A step that fails is logged and does not undo the purge. What a hook could
 * not delete keeps its row in a drained table, and the purge visits a purged
 * workspace again on every later run, so it is tried again.
 *
 * Server-only. The registry is exhaustive over the granted modules, so a module
 * added to the gate states here whether it has one.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import { pmTenantPurgeHook } from '@/lib/modules/pm/tenant-purge';
import { logger } from '@/lib/observability/logger';

export interface TenantPurgeHook {
    /** The purge keys (`<schema>.<table>`) of the tables `afterPurge` empties, which the purge itself leaves alone. */
    readonly drains: readonly string[];
    beforePurge?(tenantId: string): Promise<void>;
    afterPurge(tenantId: string): Promise<void>;
}

export const TENANT_PURGE_HOOKS: Readonly<Record<GrantedModuleId, TenantPurgeHook | null>> = {
    CRM: null,
    ERP: null,
    PM: pmTenantPurgeHook,
};

/** The registered hooks, in the gate's order. */
export function tenantPurgeHooks(): TenantPurgeHook[] {
    return Object.values(TENANT_PURGE_HOOKS).filter((h): h is TenantPurgeHook => h !== null);
}

/** Every table a hook drains: the purge issues no DELETE against one. */
export const TENANT_PURGE_DRAINED: ReadonlySet<string> = new Set(tenantPurgeHooks().flatMap((h) => h.drains));

/** Run one step of every hook for one workspace. `hooks` is the registry's unless a test names others. */
export async function runTenantPurgeHooks(step: 'beforePurge' | 'afterPurge', tenantId: string, hooks: readonly TenantPurgeHook[] = tenantPurgeHooks()): Promise<void> {
    for (const hook of hooks) {
        try {
            await hook[step]?.(tenantId);
        } catch (err) {
            logger.error('a module tenant-purge step failed; the next run tries it again', {
                component: 'tenant-purge',
                tenantId,
                step,
                err: err instanceof Error ? err : new Error(String(err)),
            });
        }
    }
}
