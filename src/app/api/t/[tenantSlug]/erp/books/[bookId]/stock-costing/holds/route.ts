import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpCostHolds } from '@/app-layer/usecases/erp/costing/reads';
import { ErpCostHoldQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Goods that wait for a cost, the oldest first (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCostHoldQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCostHolds(ctx, bookId, query));
    }),
);
