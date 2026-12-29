import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { setErpItemStockRule } from '@/app-layer/usecases/erp/stock-items';
import { ErpItemStockRuleBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Set whether an item's lots or serial numbers are tracked (P25.1a). */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; itemId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { itemId } = await params;
        const body = ErpItemStockRuleBody.parse(await req.json());
        return jsonResponse(await setErpItemStockRule(ctx, itemId, body));
    }),
);
