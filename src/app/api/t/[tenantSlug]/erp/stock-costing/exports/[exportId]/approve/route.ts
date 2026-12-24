import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { ErpStockExportApproveBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; exportId: string };

/** Release the exact files of this manifest; never by who prepared them (P26.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        const body = ErpStockExportApproveBody.parse(await req.json());
        return jsonResponse(await approveErpStockExport(ctx, exportId, body));
    }),
);
