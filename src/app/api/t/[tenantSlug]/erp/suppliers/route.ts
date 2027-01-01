import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpSupplier, listErpSuppliers } from '@/app-layer/usecases/erp/master-records';
import { ErpPartyListQuery, ErpSupplierCreateBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** ERP's suppliers (P14.1): the Vendor register's counterparties, never a second register. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpPartyListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpSuppliers(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.records_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpSupplierCreateBody.parse(await req.json());
        return jsonResponse(await createErpSupplier(ctx, body), { status: 201 });
    }),
);
