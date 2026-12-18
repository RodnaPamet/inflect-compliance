import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { requestCrmChannelSync } from '@/app-layer/usecases/crm/channel-sync';

/**
 * Ask for the connection to be read: a mailbox into CRM's inbox (P08.2), a
 * calendar's busy times into CRM (P08.3). Takes no body: the synchronisation
 * runs in the background, and a request while an earlier one still waits
 * joins it (`requested: false`, 200). A paused or revoked connection is 409.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        const result = await requestCrmChannelSync(ctx, params.connectionId);
        return jsonResponse(result, { status: result.requested ? 202 : 200 });
    }),
);
