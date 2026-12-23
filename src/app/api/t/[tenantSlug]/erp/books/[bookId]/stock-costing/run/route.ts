import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { runErpStockCosting } from '@/app-layer/usecases/erp/costing/run';

type Params = { tenantSlug: string; bookId: string };

/** Value the next movements and post the days they changed. Called again until it answers `done` (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await runErpStockCosting(ctx, bookId));
    }),
);
