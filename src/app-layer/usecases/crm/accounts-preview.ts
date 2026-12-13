/**
 * The CRM preview's reads (Inflect Business P01.3): synthetic accounts and
 * the overview counted from them. Each read asks the module's data gate
 * first, so nothing is returned for a workspace that does not hold CRM,
 * whichever page, route or key asked.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/modules/tenant-modules';
import { CRM_PREVIEW_ACCOUNTS, type CrmPreviewAccount } from './preview-fixtures';

export type { CrmPreviewAccount } from './preview-fixtures';

export interface CrmPreviewOverview {
    accounts: number;
    active: number;
    prospects: number;
    openOpportunities: number;
}

function gate(ctx: RequestContext): void {
    assertCanRead(ctx);
    assertTenantHoldsModule(ctx, 'CRM');
}

export function listCrmPreviewAccounts(ctx: RequestContext): CrmPreviewAccount[] {
    gate(ctx);
    return CRM_PREVIEW_ACCOUNTS.map((a) => ({ ...a }));
}

export function getCrmPreviewOverview(ctx: RequestContext): CrmPreviewOverview {
    gate(ctx);
    return {
        accounts: CRM_PREVIEW_ACCOUNTS.length,
        active: CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'ACTIVE').length,
        prospects: CRM_PREVIEW_ACCOUNTS.filter((a) => a.status === 'PROSPECT').length,
        openOpportunities: CRM_PREVIEW_ACCOUNTS.reduce((n, a) => n + a.openOpportunities, 0),
    };
}
