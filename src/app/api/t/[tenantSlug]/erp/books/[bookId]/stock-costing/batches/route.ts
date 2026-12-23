import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpValueBatches } from '@/app-layer/usecases/erp/costing/reads';
import { ErpValueBatchQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The journals that carry stock value, the newest first (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpValueBatchQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpValueBatches(ctx, bookId, query));
    }),
);
