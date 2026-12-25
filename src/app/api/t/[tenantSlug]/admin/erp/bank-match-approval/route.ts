import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { ErpBankApprovalSettingBody } from '@/app-layer/schemas/erp/bank.schemas';
import { getErpBankApprovalSetting, setErpBankApprovalSetting } from '@/app-layer/usecases/erp/bank-approval-setting';

/** Whether one person may both prepare and approve a bank match here (P20). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_approve', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await getErpBankApprovalSetting(ctx));
    }),
);

/** An administrator in person switches it, naming the version read (409 when it moved). */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_approve', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, ErpBankApprovalSettingBody);
        return jsonResponse(await setErpBankApprovalSetting(ctx, body));
    }),
);
