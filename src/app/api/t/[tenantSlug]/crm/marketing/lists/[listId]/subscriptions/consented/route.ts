import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { addConsentedCrmListSubscriptions } from '@/app-layer/usecases/crm/marketing-lists';
import { CrmListConsentedAddBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Put on a list everybody who consented to its purpose and has not withdrawn,
 * each with their latest grant as their basis (P09.1). An address naming no
 * person, several people or a private one is skipped and only counted.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmListConsentedAddBody);
        return jsonResponse(await addConsentedCrmListSubscriptions(ctx, params.listId, body));
    }),
);
