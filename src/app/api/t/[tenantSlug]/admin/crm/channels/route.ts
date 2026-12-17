import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmChannelConnectionCreateBody, CrmChannelConnectionListQuery } from '@/app-layer/schemas/crm/channel.schemas';
import { createCrmChannelConnection, listCrmChannelConnections } from '@/app-layer/usecases/crm/channel-connections';

/** The workspace's mailbox and calendar connections, live first (P08.1). A manager's, never a key's. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmChannelConnectionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmChannelConnections(ctx, query));
    }),
);

/**
 * A manager connects a team mailbox or a calendar. The provider is asked for
 * the kind's least access only; 409 `CRM_CHANNEL_GRANT_FAILED` with the
 * provider's failure when it does not grant it, and nothing is written.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmChannelConnectionCreateBody);
        return jsonResponse(await createCrmChannelConnection(ctx, body), { status: 201 });
    }),
);
