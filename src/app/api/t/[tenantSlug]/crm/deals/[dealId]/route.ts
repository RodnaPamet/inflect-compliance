import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmDeal, updateCrmDeal } from '@/app-layer/usecases/crm/deals';
import { CrmDealUpdateBody } from '@/app-layer/schemas/crm/deal.schemas';

/**
 * One deal with its stage history, and a change to its fields naming the
 * version the caller read. Its stage changes only through `moves`.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, dealId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmDeal(ctx, params.dealId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, dealId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDealUpdateBody);
        return jsonResponse(await updateCrmDeal(ctx, params.dealId, body));
    }),
);
