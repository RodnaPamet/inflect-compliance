import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpDepreciationRuns, prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { ErpDepreciationListQuery, ErpDepreciationPrepareBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The book's depreciation batches, the newest month first (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpDepreciationListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpDepreciationRuns(ctx, bookId, query));
    }),
);

/** Prepare a month's depreciation, for accounting and for tax (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpDepreciationPrepareBody.parse(await req.json());
        const r = await prepareErpDepreciation(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
