import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { checkCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';

/**
 * Ask the provider what the grant still allows and record it as the
 * connection's last check (P08.1). Reads only, takes no body, and moves no
 * version.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await checkCrmChannelConnection(ctx, params.connectionId));
    }),
);
