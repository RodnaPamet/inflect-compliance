/**
 * The ERP preview's reads (Inflect Business P01.3): a synthetic trial balance
 * and the overview totalled from it. Each read asks the module's data gate
 * first, so nothing is returned for a workspace that does not hold ERP,
 * whichever page, route or key asked. Nothing is posted.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/modules/tenant-modules';
import { ERP_PREVIEW_TRIAL_BALANCE, type ErpPreviewLedgerAccount } from './preview-fixtures';

export type { ErpPreviewLedgerAccount } from './preview-fixtures';

export interface ErpPreviewOverview {
    accounts: number;
    debitCents: number;
    creditCents: number;
    balanced: boolean;
}

function gate(ctx: RequestContext): void {
    assertCanRead(ctx);
    assertTenantHoldsModule(ctx, 'ERP');
}

export function listErpPreviewTrialBalance(ctx: RequestContext): ErpPreviewLedgerAccount[] {
    gate(ctx);
    return ERP_PREVIEW_TRIAL_BALANCE.map((a) => ({ ...a, name: { ...a.name } }));
}

export function getErpPreviewOverview(ctx: RequestContext): ErpPreviewOverview {
    gate(ctx);
    const debitCents = ERP_PREVIEW_TRIAL_BALANCE.reduce((n, a) => n + a.debitCents, 0);
    const creditCents = ERP_PREVIEW_TRIAL_BALANCE.reduce((n, a) => n + a.creditCents, 0);
    return { accounts: ERP_PREVIEW_TRIAL_BALANCE.length, debitCents, creditCents, balanced: debitCents === creditCents };
}
