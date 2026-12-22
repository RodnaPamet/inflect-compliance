import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { submitErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { ErpAssetStepBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** Send a draft to be approved (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const body = ErpAssetStepBody.parse(await req.json());
        return jsonResponse(await submitErpAsset(ctx, bookId, assetId, body));
    }),
);
