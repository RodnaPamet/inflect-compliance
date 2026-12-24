import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpLostEffectSettleBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';

type Params = { tenantSlug: string; effectId: string };

/** Settle one thing a restore lost (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { effectId } = await params;
        const input = ErpLostEffectSettleBody.parse(await req.json());
        return jsonResponse(await settleErpLostEffect(ctx, effectId, input));
    }),
);
