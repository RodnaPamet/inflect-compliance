import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmOrderSettingsBody } from '@/app-layer/schemas/crm/order.schemas';
import { getCrmOrderSettings, updateCrmOrderSettings } from '@/app-layer/usecases/crm/orders';

/** The workspace's order policy and how many orders are open (P10.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await getCrmOrderSettings(ctx));
    }),
);

/**
 * A sales manager in person changes the order policy, naming the version
 * read and the number of open orders reviewed (409 when either moved).
 */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmOrderSettingsBody);
        return jsonResponse(await updateCrmOrderSettings(ctx, body));
    }),
);
