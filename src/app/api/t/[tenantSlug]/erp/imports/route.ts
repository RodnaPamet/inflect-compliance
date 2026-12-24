import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { importErpMasterRecords } from '@/app-layer/usecases/erp/imports';
import { ErpImportBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** Import customers, suppliers or items (P14.1): idempotent by import key, never overwrites. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.records_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpImportBody.parse(await req.json());
        const result = await importErpMasterRecords(ctx, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
