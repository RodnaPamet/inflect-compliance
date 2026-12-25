import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { proposeErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { ErpAssetEventBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; assetId: string };

/** Propose a transfer, an impairment, a new estimate or disposal (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, assetId } = await params;
        const body = ErpAssetEventBody.parse(await req.json());
        const r = await proposeErpAssetEvent(ctx, bookId, assetId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
