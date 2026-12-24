import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockReconciliation } from '@/app-layer/usecases/erp/costing/reconciliation';
import { ErpStockReconciliationQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A month of stock against the ledger, down to the records that differ (P26.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStockReconciliationQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpStockReconciliation(ctx, bookId, query));
    }),
);
