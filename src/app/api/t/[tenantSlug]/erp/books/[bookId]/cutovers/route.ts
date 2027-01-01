import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverListQuery, ErpCutoverPlanBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';

type Params = { tenantSlug: string; bookId: string };

/** The moves of a book to ERP and who writes each area now (Inflect Business P27); planning one. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCutoverListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpCutovers(ctx, { bookId, ...query }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCutoverPlanBody.parse(await req.json());
        const result = await planErpCutover(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
