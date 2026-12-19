import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmFulfilmentOrder } from '@/app-layer/usecases/crm/delivery-notes';

/**
 * One confirmed order for fulfilment (P10.3): its lines without prices, the
 * delivery address, the deliveries and returns read from the stock system,
 * the delivery notes issued and the templates a note can use.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, orderId: string }>('crm.fulfilment', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmFulfilmentOrder(ctx, params.orderId));
    }),
);
