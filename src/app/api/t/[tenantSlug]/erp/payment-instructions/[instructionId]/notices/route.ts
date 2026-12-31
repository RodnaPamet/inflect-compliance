import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentNoticeBody } from '@/app-layer/schemas/erp/payment-dispatch.schemas';
import { getErpPaymentInstruction, recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';

type Params = { tenantSlug: string; instructionId: string };

/** One payment and everything a bank, a provider or a person said about it. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { instructionId } = await params;
        return jsonResponse(await getErpPaymentInstruction(ctx, instructionId));
    }),
);

/** Record what the bank said, with where it can be read. Never whoever released the batch. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { instructionId } = await params;
        const result = await recordErpPaymentNotice(ctx, instructionId, ErpPaymentNoticeBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
