import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { ErpCostCloseBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; exportId: string };

/** Close an export that was not released (P26.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        const body = ErpCostCloseBody.parse(await req.json());
        return jsonResponse(await rejectErpStockExport(ctx, exportId, body));
    }),
);
