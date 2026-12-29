import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { retireErpItemConversion } from '@/app-layer/usecases/erp/stock-items';

/** Stop counting an item in a unit; refused while a barcode or terms use it (P25.1a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; conversionId: string }>('erp_inventory.manage', async (_req: NextRequest, { params }, ctx) => {
        const { conversionId } = await params;
        return jsonResponse(await retireErpItemConversion(ctx, conversionId));
    }),
);
