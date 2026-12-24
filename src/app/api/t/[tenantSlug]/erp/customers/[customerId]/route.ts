import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCustomer, updateErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { ErpCustomerUpdateBody } from '@/app-layer/schemas/erp/master-records.schemas';

type Params = { tenantSlug: string; customerId: string };

/** One ERP customer with its tax registrations (P14.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { customerId } = await params;
        return jsonResponse(await getErpCustomer(ctx, customerId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { customerId } = await params;
        const body = ErpCustomerUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpCustomer(ctx, customerId, body));
    }),
);
