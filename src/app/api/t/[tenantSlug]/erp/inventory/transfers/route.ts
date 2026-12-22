import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { dispatchErpStockTransfer, listErpStockTransfers } from '@/app-layer/usecases/erp/stock-transfers';
import { ErpStockTransferBody, ErpStockTransferListQuery } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Transfers between warehouses: the list, and sending one (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockTransferListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockTransfers(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockTransferBody.parse(await req.json());
        const answer = await dispatchErpStockTransfer(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
