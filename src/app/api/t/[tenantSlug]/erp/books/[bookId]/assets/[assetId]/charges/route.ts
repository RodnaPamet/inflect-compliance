import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpAssetCharges } from '@/app-layer/usecases/erp/assets/reads';
import { ErpAssetPageQuery } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** What posted batches charged one asset, the newest month first (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const query = ErpAssetPageQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpAssetCharges(ctx, bookId, assetId, query));
    }),
);
