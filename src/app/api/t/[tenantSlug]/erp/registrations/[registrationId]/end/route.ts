import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { endErpTaxRegistration } from '@/app-layer/usecases/erp/master-records';
import { ErpTaxRegistrationEndBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** End a live tax registration; it is never rewritten (P14.1). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; registrationId: string }>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { registrationId } = await params;
        const body = ErpTaxRegistrationEndBody.parse(await req.json());
        return jsonResponse(await endErpTaxRegistration(ctx, registrationId, body.validTo));
    }),
);
