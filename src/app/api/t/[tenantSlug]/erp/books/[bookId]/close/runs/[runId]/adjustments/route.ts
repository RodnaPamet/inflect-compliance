import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpCloseAdjustments, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { ErpCloseAdjustmentBody, ErpCloseLimitQuery } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** The closing entries of a close (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const query = ErpCloseLimitQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCloseAdjustments(ctx, bookId, runId, query));
    }),
);

/** Propose a closing entry (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const input = ErpCloseAdjustmentBody.parse(await req.json());
        const result = await proposeErpCloseAdjustment(ctx, bookId, runId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
