import { NextRequest } from 'next/server';
import { getInventoryReadiness } from '@/app-layer/usecases/audit-inventory';
import { InventoryAuditQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The stock lists of an audit, and what its data is enough for (Infleqt Audit 7a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryAuditQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getInventoryReadiness(ctx, query));
    }),
);
