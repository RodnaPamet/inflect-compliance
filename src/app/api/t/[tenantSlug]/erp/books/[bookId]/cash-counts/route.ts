import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashCountBody, ErpCashCountsQuery } from '@/app-layer/schemas/erp/cash.schemas';
import { listErpCashCounts, recordErpCashCount } from '@/app-layer/usecases/erp/cash-counts';

type Params = { tenantSlug: string; bookId: string };

/** The drawer counts of a book, newest first (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpCashCounts(ctx, bookId, ErpCashCountsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Record what was in a drawer, counted by somebody other than its custodian. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await recordErpCashCount(ctx, bookId, ErpCashCountBody.parse(await req.json())));
    }),
);
