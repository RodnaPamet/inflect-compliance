import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { receiveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { ErpStockReceiveBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Put goods on hand with no order behind them (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockReceiveBody.parse(await req.json());
        const answer = await receiveErpStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
