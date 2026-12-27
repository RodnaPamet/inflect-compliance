import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';

type Params = { tenantSlug: string; cashBoxId: string };

/** One cash box. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { cashBoxId } = await params;
        return jsonResponse(await getErpCashBox(ctx, cashBoxId));
    }),
);
