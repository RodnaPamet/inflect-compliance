import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStockRefreshBody } from '@/app-layer/schemas/crm/stock.schemas';
import { refreshCrmStockMovements } from '@/app-layer/usecases/crm/stock-mirror';

/**
 * Read the stock system's deliveries and returns now and count them on the
 * sales orders they name (P10.2). A person who works deals, never a key. The
 * answer says how the read ended and how many movements were applied,
 * refused, already kept or sent again with other content; nothing is
 * written to the stock system.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.deals_manage', async (req: NextRequest, _routeArgs, ctx) => {
        await parseJsonBody(req, CrmStockRefreshBody);
        return jsonResponse(await refreshCrmStockMovements(ctx));
    }),
);
