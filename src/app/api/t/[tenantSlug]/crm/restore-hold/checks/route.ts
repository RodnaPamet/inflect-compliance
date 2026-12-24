import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';

/**
 * Run CRM's four restore checks (P13.2b) and record what they found:
 * deletions, suppressions, provider records and stored objects. Releases
 * nothing; the hold's version moves.
 *
 * 200 with the hold and its checks; 409 `CRM_RESTORE_NOT_HELD`; 403 for a key.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await runCrmRestoreChecks(ctx));
    }),
);
