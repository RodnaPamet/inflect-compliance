import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { ErpPayeeDecisionBody } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; payeeId: string };

/** Verify a payee's account or turn it down (P21). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { payeeId } = await params;
        return jsonResponse(await decideErpPayee(ctx, payeeId, ErpPayeeDecisionBody.parse(await req.json())));
    }),
);
