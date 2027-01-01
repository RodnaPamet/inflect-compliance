import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpParallelRuns, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { ErpParallelListQuery, ErpParallelOpenBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The months a book ran beside its former system (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpParallelListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpParallelRuns(ctx, { bookId, ...query }));
    }),
);

/** Begin one, in a rehearsal workspace (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpParallelOpenBody.parse(await req.json());
        const result = await openErpParallelRun(ctx, { ...input, bookId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
