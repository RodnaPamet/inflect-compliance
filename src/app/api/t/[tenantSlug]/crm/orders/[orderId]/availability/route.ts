import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmOrderAvailability } from '@/app-layer/usecases/crm/stock-availability';

/**
 * What the stock system holds for each of an order's lines now, with the
 * time every figure is from (P10.2). Read when asked, never kept; a figure
 * that is not fresh promises nothing, and a provider that does not answer is
 * unavailable, never zero. CRM reserves nothing.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, orderId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmOrderAvailability(ctx, params.orderId));
    }),
);
