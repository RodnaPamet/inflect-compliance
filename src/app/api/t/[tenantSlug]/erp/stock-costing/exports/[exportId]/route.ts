import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockExport } from '@/app-layer/usecases/erp/costing/exports';

type Params = { tenantSlug: string; exportId: string };

/** One stock export: its files, hashes, totals and revisions (P26.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        return jsonResponse(await getErpStockExport(ctx, exportId));
    }),
);
