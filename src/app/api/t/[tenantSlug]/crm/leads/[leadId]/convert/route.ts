import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { convertCrmLead } from '@/app-layer/usecases/crm/leads';
import { CrmLeadConvertBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Convert a lead into a customer, once, in one transaction: into an account
 * the caller names (an exact verified match first) or a new one. A repeat, or
 * the loser of a simultaneous conversion, returns the first result and writes
 * nothing. The lead stays, linked to what it became.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmLeadConvertBody);
        return jsonResponse(await convertCrmLead(ctx, params.leadId, body));
    }),
);
