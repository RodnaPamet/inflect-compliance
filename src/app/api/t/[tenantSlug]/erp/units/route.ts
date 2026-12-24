import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpUnit, listErpUnits } from '@/app-layer/usecases/erp/master-records';
import { ErpUnitCreateBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** ERP's units of measure (P14.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse({ items: await listErpUnits(ctx) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.records_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpUnitCreateBody.parse(await req.json());
        return jsonResponse(await createErpUnit(ctx, body), { status: 201 });
    }),
);
