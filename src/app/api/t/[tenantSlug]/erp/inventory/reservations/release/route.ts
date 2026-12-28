import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { releaseErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { ErpStockReleaseBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Give held stock back to what is free (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockReleaseBody.parse(await req.json());
        const answer = await releaseErpStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
