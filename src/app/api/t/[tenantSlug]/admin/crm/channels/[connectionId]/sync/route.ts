import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { requestCrmMailboxSync } from '@/app-layer/usecases/crm/mail-sync';

/**
 * Ask for the mailbox to be read into CRM's inbox (P08.2). Takes no body:
 * the synchronisation runs in the background, and a request while an
 * earlier one still waits joins it (`requested: false`, 200). A calendar, a
 * paused or a revoked connection is 409.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        const result = await requestCrmMailboxSync(ctx, params.connectionId);
        return jsonResponse(result, { status: result.requested ? 202 : 200 });
    }),
);
