import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { closeErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { ErpAssetCloseBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string; eventId: string };

/** Refuse a change another person proposed (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId, eventId } = await params;
        const body = ErpAssetCloseBody.parse(await req.json());
        return jsonResponse(await closeErpAssetEvent(ctx, bookId, assetId, eventId, { ...body, as: 'REJECTED' }));
    }),
);
