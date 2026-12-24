import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { receiveErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { ErpStockTransferReceiptBody } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Put some or all of a transfer on hand at its destination (P25.2b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; transferId: string }>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { transferId } = await params;
        const body = ErpStockTransferReceiptBody.parse(await req.json());
        const answer = await receiveErpStockTransfer(ctx, transferId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
