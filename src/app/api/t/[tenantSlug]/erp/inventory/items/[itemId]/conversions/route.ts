import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { addErpItemConversion } from '@/app-layer/usecases/erp/stock-items';
import { ErpItemConversionBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Count an item in another unit (P25.1a). 200 when it already is, at the same figure. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; itemId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { itemId } = await params;
        const body = ErpItemConversionBody.parse(await req.json());
        const result = await addErpItemConversion(ctx, itemId, body);
        return jsonResponse(result, { status: result.created ? 201 : 200 });
    }),
);
