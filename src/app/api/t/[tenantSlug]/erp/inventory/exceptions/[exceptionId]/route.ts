import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getStockException } from '@/app-layer/usecases/erp/stock-exceptions';

/** One report of missing units (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; exceptionId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { exceptionId } = await params;
        return jsonResponse(await getStockException(ctx, exceptionId));
    }),
);
