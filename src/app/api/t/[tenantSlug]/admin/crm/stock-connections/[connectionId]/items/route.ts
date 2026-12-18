import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { CrmStockItemListQuery } from '@/app-layer/schemas/crm/stock.schemas';
import { listCrmStockProviderItems } from '@/app-layer/usecases/crm/stock-links';

/**
 * The stock system's items, a page at a time, each with the product linked
 * to it (P10.2). Read from the provider when asked; a provider that does not
 * answer is 409 `CRM_STOCK_PROVIDER_UNANSWERED`, never an empty page.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const query = CrmStockItemListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmStockProviderItems(ctx, params.connectionId, query));
    }),
);
