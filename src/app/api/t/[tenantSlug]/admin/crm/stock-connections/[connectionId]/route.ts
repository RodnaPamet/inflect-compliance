import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStockConnectionUpdateBody } from '@/app-layer/schemas/crm/stock.schemas';
import { getCrmStockConnection, updateCrmStockConnection } from '@/app-layer/usecases/crm/stock-connections';

/** One stock connection: its last read of the provider, its counts and what the caller may do (P10.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmStockConnection(ctx, params.connectionId));
    }),
);

/**
 * Rename a connection, stop using it or use it again, naming the version
 * read (409 `CRM_STALE_VERSION` with the latest). What it linked and
 * mirrored stays.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStockConnectionUpdateBody);
        return jsonResponse(await updateCrmStockConnection(ctx, params.connectionId, body));
    }),
);
