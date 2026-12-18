import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStockConnectionCreateBody } from '@/app-layer/schemas/crm/stock.schemas';
import { createCrmStockConnection, listCrmStockConnections } from '@/app-layer/usecases/crm/stock-connections';

/** The workspace's stock connections, the one in use first (P10.2). A sales manager's, a person, never a key. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmStockConnections(ctx));
    }),
);

/**
 * Connect the stock system CRM reads: a provider and a label. Refused (409)
 * while another connection is in use. It holds no credential, and CRM writes
 * nothing to the stock system.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmStockConnectionCreateBody);
        return jsonResponse(await createCrmStockConnection(ctx, body), { status: 201 });
    }),
);
