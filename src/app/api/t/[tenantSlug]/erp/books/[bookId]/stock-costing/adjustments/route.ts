import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { prepareErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { listErpCostAdjustments } from '@/app-layer/usecases/erp/costing/reads';
import { ErpCostAdjustmentBody, ErpCostAdjustmentQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Costs and changes of value people stated, the newest first (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCostAdjustmentQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCostAdjustments(ctx, bookId, query));
    }),
);

/** State a cost, a late cost, a write-down or a settlement; another person approves it (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpCostAdjustmentBody.parse(await req.json());
        const r = await prepareErpCostAdjustment(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
