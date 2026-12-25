import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { ErpAssetApproveBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** Approve an asset another person prepared, and capitalise it (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const body = ErpAssetApproveBody.parse(await req.json());
        return jsonResponse(await approveErpAsset(ctx, bookId, assetId, body));
    }),
);
