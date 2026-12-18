import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmSalesOrder } from '@/app-layer/usecases/crm/orders';

/** One sales order with its lines, its history and its revision's finance entry (P10.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, orderId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmSalesOrder(ctx, params.orderId));
    }),
);
