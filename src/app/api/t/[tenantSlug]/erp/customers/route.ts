import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpCustomer, listErpCustomers } from '@/app-layer/usecases/erp/master-records';
import { ErpCustomerCreateBody, ErpPartyListQuery } from '@/app-layer/schemas/erp/master-records.schemas';

/** ERP's customers (P14.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpPartyListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpCustomers(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.records_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpCustomerCreateBody.parse(await req.json());
        return jsonResponse(await createErpCustomer(ctx, body), { status: 201 });
    }),
);
