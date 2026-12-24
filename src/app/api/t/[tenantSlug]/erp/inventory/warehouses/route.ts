import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpWarehouse, listErpWarehouses } from '@/app-layer/usecases/erp/warehouses';
import { ErpWarehouseCreateBody, ErpWarehouseListQuery } from '@/app-layer/schemas/erp/inventory.schemas';

/** ERP's warehouses, each with the system that writes its stock (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpWarehouseListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpWarehouses(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpWarehouseCreateBody.parse(await req.json());
        return jsonResponse(await createErpWarehouse(ctx, body), { status: 201 });
    }),
);
