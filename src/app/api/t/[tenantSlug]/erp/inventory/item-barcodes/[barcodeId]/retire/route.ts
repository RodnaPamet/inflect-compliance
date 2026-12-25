import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { retireErpItemBarcode } from '@/app-layer/usecases/erp/stock-items';

/** Take a barcode out of force; another item may then carry it (P25.1a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; barcodeId: string }>('erp_inventory.manage', async (_req: NextRequest, { params }, ctx) => {
        const { barcodeId } = await params;
        return jsonResponse(await retireErpItemBarcode(ctx, barcodeId));
    }),
);
