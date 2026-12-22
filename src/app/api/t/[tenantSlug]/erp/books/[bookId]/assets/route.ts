import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { draftErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { listErpAssets } from '@/app-layer/usecases/erp/assets/reads';
import { ErpAssetDraftBody, ErpAssetListQuery } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The book's fixed assets, the newest first, with what is written off each (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpAssetListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpAssets(ctx, bookId, query));
    }),
);

/** Draft an asset from a posted purchase or an opening record (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpAssetDraftBody.parse(await req.json());
        const r = await draftErpAsset(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
