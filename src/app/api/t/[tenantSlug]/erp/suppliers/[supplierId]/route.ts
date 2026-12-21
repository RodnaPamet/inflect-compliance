import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSupplier, updateErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { ErpSupplierUpdateBody } from '@/app-layer/schemas/erp/master-records.schemas';

type Params = { tenantSlug: string; supplierId: string };

/** One ERP supplier with its tax registrations (P14.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { supplierId } = await params;
        return jsonResponse(await getErpSupplier(ctx, supplierId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { supplierId } = await params;
        const body = ErpSupplierUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpSupplier(ctx, supplierId, body));
    }),
);
