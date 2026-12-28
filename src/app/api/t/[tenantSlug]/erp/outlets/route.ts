import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpOutlet, listErpOutlets } from '@/app-layer/usecases/erp/outlets';
import { ErpOutletCreateBody, ErpOutletListQuery } from '@/app-layer/schemas/erp/sales-order.schemas';

/** Where the workspace sells: shops, stands and e-shops (Inflect Business P25.3a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpOutlets(ctx, ErpOutletListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpOutletCreateBody.parse(await req.json());
        return jsonResponse(await createErpOutlet(ctx, body), { status: 201 });
    }),
);
