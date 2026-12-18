import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { releaseCrmMarketingDispatchHold } from '@/app-layer/usecases/crm/campaign-dispatch';
import { CrmMarketingHoldReleaseBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * A sales manager releases the workspace's campaign hold (P09.2a2), in
 * person. CRM reads the whole of the sink back first, and a hold whose
 * read-back is not complete stays (409 `CRM_MARKETING_HOLD_UNRECONCILED`).
 * Releasing sends nothing: each held campaign was paused, and a person
 * resumes it. The body names the version of the hold read.
 *
 * 200 with the hold as it now stands; 409 `CRM_MARKETING_NOT_HELD`,
 * `CRM_STALE_VERSION`; 403 for a key.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmMarketingHoldReleaseBody);
        return jsonResponse(await releaseCrmMarketingDispatchHold(ctx, body));
    }),
);
