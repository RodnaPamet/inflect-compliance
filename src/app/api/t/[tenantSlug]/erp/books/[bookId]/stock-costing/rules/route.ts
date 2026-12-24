import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCostingSetup } from '@/app-layer/usecases/erp/costing/setup';

type Params = { tenantSlug: string; bookId: string };

/** The company's warehouses, cost classes and costing policies (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpCostingSetup(ctx, bookId));
    }),
);
