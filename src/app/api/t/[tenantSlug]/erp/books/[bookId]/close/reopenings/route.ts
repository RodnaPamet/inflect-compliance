import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpPeriodReopenings, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { ErpCloseListQuery, ErpPeriodReopeningBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The requests to reopen a month (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCloseListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpPeriodReopenings(ctx, bookId, query));
    }),
);

/** Ask to reopen the latest closed month (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpPeriodReopeningBody.parse(await req.json());
        const result = await requestErpPeriodReopening(ctx, { ...input, bookId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
