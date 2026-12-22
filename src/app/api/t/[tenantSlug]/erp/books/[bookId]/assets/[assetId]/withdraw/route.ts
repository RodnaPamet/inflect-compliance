import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { ErpAssetCloseBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** Take back a draft or a submitted asset (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const body = ErpAssetCloseBody.parse(await req.json());
        return jsonResponse(await withdrawErpAsset(ctx, bookId, assetId, body));
    }),
);
