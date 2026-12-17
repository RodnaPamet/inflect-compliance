import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmChannelConnectionRevokeBody } from '@/app-layer/schemas/crm/channel.schemas';
import { revokeCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';

/**
 * Revoke a connection's grant, naming the version read (P08.1). It is revoked
 * here first and final; `providerRevoked` says whether the provider also
 * released the grant.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmChannelConnectionRevokeBody);
        return jsonResponse(await revokeCrmChannelConnection(ctx, params.connectionId, body));
    }),
);
