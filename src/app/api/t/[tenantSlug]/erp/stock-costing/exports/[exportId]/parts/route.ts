import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';

type Params = { tenantSlug: string; exportId: string };

/** Write the next part of the files. Called again until it answers `done` (P26.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        return jsonResponse(await buildErpStockExport(ctx, exportId));
    }),
);
