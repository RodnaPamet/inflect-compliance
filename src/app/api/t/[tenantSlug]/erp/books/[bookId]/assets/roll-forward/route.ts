import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAssetRollForward } from '@/app-layer/usecases/erp/assets/reads';
import { ErpAssetRollForwardQuery } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string };

/** How the register moved between two months, per account (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpAssetRollForwardQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpAssetRollForward(ctx, bookId, query));
    }),
);
