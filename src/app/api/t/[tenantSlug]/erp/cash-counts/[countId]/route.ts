import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCashCount } from '@/app-layer/usecases/erp/cash-counts';

type Params = { tenantSlug: string; countId: string };

/** One drawer count. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        return jsonResponse(await getErpCashCount(ctx, countId));
    }),
);
