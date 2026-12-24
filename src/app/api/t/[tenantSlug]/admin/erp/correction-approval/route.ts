import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { ErpCorrectionApprovalBody } from '@/app-layer/schemas/erp/routing.schemas';
import { getErpCorrectionApproval, turnOnErpCorrectionApproval } from '@/app-layer/usecases/erp/correction-approval';

/** Whether corrections of external documents take a second approver, and how many people can approve (P16.H). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_approve', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await getErpCorrectionApproval(ctx));
    }),
);

/** An administrator in person turns the second approver on, for good. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_approve', async (req: NextRequest, _routeArgs, ctx) => {
        await parseJsonBody(req, ErpCorrectionApprovalBody);
        return jsonResponse(await turnOnErpCorrectionApproval(ctx));
    }),
);
