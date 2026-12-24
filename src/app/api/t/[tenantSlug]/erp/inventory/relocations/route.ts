import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { relocateErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { ErpStockRelocateBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Carry free stock between bins of one warehouse (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockRelocateBody.parse(await req.json());
        const answer = await relocateErpStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
