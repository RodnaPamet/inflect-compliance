import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmChannelConnectionUpdateBody } from '@/app-layer/schemas/crm/channel.schemas';
import { getCrmChannelConnection, updateCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';

/** One mailbox or calendar connection: its access, members, last sync and check, and what the caller may do (P08.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmChannelConnection(ctx, params.connectionId));
    }),
);

/**
 * Rename a connection, turn an opt-in on or off, name its members, or pause
 * or resume synchronisation, naming the version read. Turning an opt-in on
 * asks the provider again (409 `CRM_CHANNEL_GRANT_FAILED` when it does not
 * grant it); 409 `CRM_STALE_VERSION` with the latest version.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmChannelConnectionUpdateBody);
        return jsonResponse(await updateCrmChannelConnection(ctx, params.connectionId, body));
    }),
);
