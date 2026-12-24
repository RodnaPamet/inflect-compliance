import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { dispatchErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { ErpStockDispatchBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Take reserved or free stock out (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockDispatchBody.parse(await req.json());
        const answer = await dispatchErpStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
