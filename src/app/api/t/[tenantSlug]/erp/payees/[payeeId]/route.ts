import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPayee } from '@/app-layer/usecases/erp/payment-payees';

type Params = { tenantSlug: string; payeeId: string };

/** One payee, with its whole account number (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { payeeId } = await params;
        return jsonResponse(await getErpPayee(ctx, payeeId));
    }),
);
