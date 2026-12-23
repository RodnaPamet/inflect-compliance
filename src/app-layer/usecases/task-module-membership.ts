import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { modulesReadableBy } from '@/lib/modules/gate';

/**
 * Is any of these tasks a module's (`Task.sourceModule`)? Asked about rows the
 * caller has already read, under the same row policies, and answered without a
 * query for a caller who can read no module.
 */
export async function anyModuleTaskAmong(ctx: RequestContext, taskIds: readonly string[]): Promise<boolean> {
    if (taskIds.length === 0) return false;
    if (modulesReadableBy(ctx.heldModules, ctx.appPermissions).length === 0) return false;
    const found = await runInTenantContext(ctx, (db) =>
        db.task.findFirst({
            where: { tenantId: ctx.tenantId, id: { in: [...taskIds] }, sourceModule: { not: null } },
            select: { id: true },
        }),
    );
    return found !== null;
}
