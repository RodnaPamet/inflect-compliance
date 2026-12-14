import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmProducts } from '@/app-layer/usecases/crm/products';
import { CrmProductListQuery } from '@/app-layer/schemas/crm/quote.schemas';

/** The product catalogue a quote line may start from, by name (P06.1). Changing it is the admin section's. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmProductListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmProducts(ctx, { ...query, includeRetired: query.includeRetired === 'true' }));
    }),
);
