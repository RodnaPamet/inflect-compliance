import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { readCrmConsentEligibility } from '@/app-layer/usecases/crm/consent';
import { CrmConsentEligibilityBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Whether a contact point may be contacted for a purpose now, and the reason.
 * A POST so that the address or number stays out of URLs and access logs; it
 * writes nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmConsentEligibilityBody);
        return jsonResponse(await readCrmConsentEligibility(ctx, body));
    }),
);
