import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { releaseCrmRestoreHold } from '@/app-layer/usecases/crm/restore-checks';
import { CrmRestoreHoldReleaseBody } from '@/app-layer/schemas/crm/restore-hold.schemas';

/**
 * A sales manager releases CRM's restore hold (P13.2b), in person. The four
 * restore checks run again, and the hold is released only when all of them
 * pass; CRM's events then flow again. The body names the version read.
 *
 * 200 with the released hold and how many events were queued again; 409
 * `CRM_RESTORE_CHECKS_FAILED` (with the checks), `CRM_RESTORE_NOT_HELD`,
 * `CRM_STALE_VERSION`; 403 for a key.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmRestoreHoldReleaseBody);
        return jsonResponse(await releaseCrmRestoreHold(ctx, body));
    }),
);
