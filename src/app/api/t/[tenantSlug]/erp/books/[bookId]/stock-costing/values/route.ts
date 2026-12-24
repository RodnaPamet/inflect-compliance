import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockValues } from '@/app-layer/usecases/erp/costing/reads';
import { ErpStockValueQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** What each item in each warehouse is worth, with totals (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStockValueQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpStockValues(ctx, bookId, query));
    }),
);
