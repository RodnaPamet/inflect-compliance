import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockValue } from '@/app-layer/usecases/erp/costing/reads';

type Params = { tenantSlug: string; bookId: string; poolId: string };

/** One value, how it is kept and the arrivals still in it (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, poolId } = await params;
        return jsonResponse(await getErpStockValue(ctx, bookId, poolId));
    }),
);
