import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { qualifyCrmLead } from '@/app-layer/usecases/crm/leads';
import { CrmLeadVersionBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Qualify a new lead the caller works.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.leads_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmLeadVersionBody);
        return jsonResponse(await qualifyCrmLead(ctx, params.leadId, body));
    }),
);
