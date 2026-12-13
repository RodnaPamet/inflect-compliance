import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { assignCrmLead } from '@/app-layer/usecases/crm/leads';
import { CrmLeadAssignBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * A sales manager gives an open lead to a member who can work leads, or back
 * to the review queue (`ownerUserId: null`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmLeadAssignBody);
        return jsonResponse(await assignCrmLead(ctx, params.leadId, body));
    }),
);
