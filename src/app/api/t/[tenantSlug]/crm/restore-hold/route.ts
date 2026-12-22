import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';

/**
 * CRM's restore hold (P13.2b), as a sales manager reads it in person: whether
 * CRM's dispatch is held after a database restore, what the manifest names
 * (counts only) and what the last run of the restore checks found.
 *
 * 200 `{ held: false, hold: null }` when nothing is held; 403 for a key.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await readCrmRestoreHold(ctx));
    }),
);
