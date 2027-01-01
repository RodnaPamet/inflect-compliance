import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpGoodsNotBilled } from '@/app-layer/usecases/erp/costing/reconciliation';
import { ErpGoodsNotBilledQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Goods received and not billed, by order line and age (P26.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpGoodsNotBilledQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpGoodsNotBilled(ctx, bookId, query));
    }),
);
