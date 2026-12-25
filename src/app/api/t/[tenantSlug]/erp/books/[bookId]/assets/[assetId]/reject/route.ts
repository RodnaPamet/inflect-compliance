import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { ErpAssetCloseBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** Refuse an asset another person submitted (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const body = ErpAssetCloseBody.parse(await req.json());
        return jsonResponse(await rejectErpAsset(ctx, bookId, assetId, body));
    }),
);
