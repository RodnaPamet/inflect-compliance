import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockCostingStatus } from '@/app-layer/usecases/erp/costing/reads';

type Params = { tenantSlug: string; bookId: string };

/** How far the company's stock is valued, and what waits for a person (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpStockCostingStatus(ctx, bookId));
    }),
);
