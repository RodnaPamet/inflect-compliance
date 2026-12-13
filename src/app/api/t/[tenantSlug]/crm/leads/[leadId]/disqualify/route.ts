import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { disqualifyCrmLead } from '@/app-layer/usecases/crm/leads';
import { CrmLeadDisqualifyBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Close an open lead the caller works, with a reason from the list.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.leads_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmLeadDisqualifyBody);
        return jsonResponse(await disqualifyCrmLead(ctx, params.leadId, body));
    }),
);
