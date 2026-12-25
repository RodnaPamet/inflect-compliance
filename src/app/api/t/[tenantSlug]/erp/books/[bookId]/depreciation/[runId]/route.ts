import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpDepreciationRun } from '@/app-layer/usecases/erp/assets/depreciation';
import { ErpAssetPageQuery } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** One batch with a page of its lines (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const query = ErpAssetPageQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpDepreciationRun(ctx, bookId, runId, query));
    }),
);
