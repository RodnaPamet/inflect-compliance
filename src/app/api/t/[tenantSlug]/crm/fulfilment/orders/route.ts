import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { CrmFulfilmentOrderListQuery } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { listCrmFulfilmentOrders } from '@/app-layer/usecases/crm/delivery-notes';

/**
 * The workspace's confirmed orders, for fulfilment (P10.3): newest
 * confirmation first, what each ships and to whom, never a price, a
 * discount or a deal. A person who works fulfilment, never a key.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.fulfilment', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmFulfilmentOrders(ctx, CrmFulfilmentOrderListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
