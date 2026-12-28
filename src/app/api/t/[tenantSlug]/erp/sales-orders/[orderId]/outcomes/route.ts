import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { ErpDeliveryOutcomeBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Record what became of a dispatch, once (P25.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpDeliveryOutcomeBody.parse(await req.json());
        const answer = await recordErpDeliveryOutcome(ctx, orderId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
