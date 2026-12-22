import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashCountReviewBody } from '@/app-layer/schemas/erp/cash.schemas';
import { reviewErpCashCount } from '@/app-layer/usecases/erp/cash-counts';

type Params = { tenantSlug: string; countId: string };

/** Accept a drawer count or ask for another. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        return jsonResponse(await reviewErpCashCount(ctx, countId, ErpCashCountReviewBody.parse(await req.json())));
    }),
);
