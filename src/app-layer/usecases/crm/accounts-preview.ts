/**
 * The CRM preview's reads (Inflect Business P01.3): synthetic accounts and
 * the overview counted from them. Each read asks the module's data gate
 * first, so nothing is returned for a workspace that does not hold CRM,
 * whichever page, route or key asked.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';
import { CRM_PREVIEW_ACCOUNTS, type CrmPreviewAccount } from './preview-fixtures';

export type { CrmPreviewAccount } from './preview-fixtures';

export interface CrmPreviewOverview {
    accounts: number;
    active: number;
    prospects: number;
    openOpportunities: number;
}

async function gate(ctx: RequestContext): Promise<void> {
    assertCanRead(ctx);
    await assertTenantHoldsModule(ctx, 'CRM');
}

export async function listCrmPreviewAccounts(ctx: RequestContext): Promise<CrmPreviewAccount[]> {
    await gate(ctx);
    return CRM_PREVIEW_ACCOUNTS.map((a) => ({ ...a }));
}

export async function getCrmPreviewOverview(ctx: RequestContext): Promise<CrmPreviewOverview> {
    await gate(ctx);
    return {
        accounts: CRM_PREVIEW_ACCOUNTS.length,
        active: CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'ACTIVE').length,
        prospects: CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'PROSPECT').length,
        openOpportunities: CRM_PREVIEW_ACCOUNTS.reduce((n, a) => n + a.openOpportunities, 0),
    };
}
