/**
 * What every ERP page says above itself (Inflect Business P27): that this is a
 * rehearsal workspace, and that ERP is on hold after a restore. Two reads of at
 * most one row each, because every page asks. Null for somebody who
 * reads nothing of ERP; nothing is refused or recorded, since nobody asked for it.
 */
import type { RequestContext } from '@/app-layer/types';
import { readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import { runInTenantContext } from '@/lib/db-context';
import { modulesReadableBy } from '@/lib/modules/gate';
import { isErpRehearsalInTx } from './cutover/authority';

export interface ErpStanding {
    readonly rehearsal: boolean;
    readonly held: boolean;
}

export async function readErpStanding(ctx: RequestContext): Promise<ErpStanding | null> {
    if (!modulesReadableBy(ctx.heldModules, ctx.appPermissions).includes('ERP')) return null;
    return runInTenantContext(ctx, async (db) => ({
        rehearsal: await isErpRehearsalInTx(db, ctx.tenantId),
        held: (await readOpenModuleDispatchHold(db, ctx.tenantId, 'ERP')) !== null,
    }));
}
