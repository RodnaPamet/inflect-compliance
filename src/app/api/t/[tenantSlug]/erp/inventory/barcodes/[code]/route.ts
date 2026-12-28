import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { lookupErpBarcode } from '@/app-layer/usecases/erp/stock-items';

/** What a scanned code names: the item, the unit and its worth in base units (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; code: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { code } = await params;
        return jsonResponse(await lookupErpBarcode(ctx, code));
    }),
);
