import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { addErpTaxRegistration } from '@/app-layer/usecases/erp/master-records';
import { ErpTaxRegistrationBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** Add a VAT or company registration to an ERP customer (P14.1). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; customerId: string }>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { customerId } = await params;
        const body = ErpTaxRegistrationBody.parse(await req.json());
        const result = await addErpTaxRegistration(ctx, { customerId }, body);
        return jsonResponse(result, { status: result.created ? 201 : 200 });
    }),
);
