import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAsset } from '@/app-layer/usecases/erp/assets/reads';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** One asset with both schedules, their forecast, who carries it and its changes (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        return jsonResponse(await getErpAsset(ctx, bookId, assetId));
    }),
);
