import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listStockCorrections, prepareStockCorrection } from '@/app-layer/usecases/erp/stock-corrections';
import { ErpStockCorrectionBody, ErpStockDecisionListQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** Stock corrections: the list, and preparing one (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockDecisionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listStockCorrections(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockCorrectionBody.parse(await req.json());
        const answer = await prepareStockCorrection(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
