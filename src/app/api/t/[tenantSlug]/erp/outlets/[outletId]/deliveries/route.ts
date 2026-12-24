import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpDeliveryAttribution } from '@/app-layer/usecases/erp/delivery-outcomes';
import { ErpDeliveryAttributionQuery } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; outletId: string };

/** What an e-shop in the alternative regime delivered in a month, by delivery day (P25.3a). Nothing is filed. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (req: NextRequest, { params }, ctx) => {
        const { outletId } = await params;
        const { month } = ErpDeliveryAttributionQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await readErpDeliveryAttribution(ctx, { outletId, month }));
    }),
);
