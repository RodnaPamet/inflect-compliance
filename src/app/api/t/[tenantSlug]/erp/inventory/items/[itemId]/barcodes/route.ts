import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { addErpItemBarcode } from '@/app-layer/usecases/erp/stock-items';
import { ErpItemBarcodeBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Give an item a barcode (P25.1a). 200 when it already carries it. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; itemId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { itemId } = await params;
        const body = ErpItemBarcodeBody.parse(await req.json());
        const result = await addErpItemBarcode(ctx, itemId, body);
        return jsonResponse(result, { status: result.created ? 201 : 200 });
    }),
);
