import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpCloseRuns, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { ErpCloseListQuery, ErpCloseStartBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The closes of a book's months (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCloseListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCloseRuns(ctx, bookId, query));
    }),
);

/** Start the close of a month (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCloseStartBody.parse(await req.json());
        const result = await startErpCloseRun(ctx, { ...input, bookId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
